"""JSON-RPC, the hook's read functions and transaction signing."""
import json
import urllib.request

from eth_abi import decode, encode
from eth_account import Account
from eth_utils import keccak, to_checksum_address

HOOK_SETS_FEE = 0x800000  # fee field of a pool key whose hook returns the fee
POOLS_SLOT = 6  # PoolManager storage slot of the pools mapping
HEADERS = {"content-type": "application/json", "user-agent": "Mozilla/5.0"}


SWAP_TOPIC = "0x" + keccak(text="Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)").hex()
LOG_SPAN = 10_000  # blocks per eth_getLogs call


def post(url, body, timeout=5):
    req = urllib.request.Request(url, json.dumps(body).encode(), HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def get(url, timeout=5):
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=timeout) as r:
        return json.load(r)


def selector(signature):
    return keccak(text=signature)[:4]


class Rpc:
    def __init__(self, url, timeout=5):
        self.url, self.timeout = url, timeout

    def call(self, method, params=(), timeout=None):
        r = post(self.url, {"jsonrpc": "2.0", "id": 1, "method": method, "params": list(params)}, timeout or self.timeout)
        if "error" in r:
            raise RuntimeError(f"{method}: {r['error'].get('message')}")
        return r["result"]

    def read(self, to, signature, types=(), args=(), out=()):
        data = selector(signature) + encode(types, args)
        raw = bytes.fromhex(self.call("eth_call", [{"to": to, "data": "0x" + data.hex()}, "latest"])[2:])
        return decode(out, raw)


class Hook:
    def __init__(self, rpc, address, pool_manager):
        self.rpc, self.address, self.pool_manager = rpc, to_checksum_address(address), pool_manager

    def params(self):
        names = ("min_fee", "stale_fee", "max_age", "updater", "since")
        return dict(zip(names, self.rpc.read(self.address, "params()", out=("uint24", "uint24", "uint16", "address", "uint32"))))

    def feed(self, c0, c1):
        """(sqrtBaseX96, word index, shift) of a pair; sqrtBaseX96 is 0 without a feed."""
        return self.rpc.read(self.address, "getFeed(address,address)", ("address", "address"), (c0, c1), ("uint160", "uint8", "uint8"))

    def word(self, writer, index=0):
        return self.rpc.read(self.address, "getWord(address,uint8)", ("address", "uint8"), (writer, index), ("uint256",))[0]

    def live(self, c0, c1):
        return self.rpc.read(self.address, "targets(address,address)", ("address", "address"), (c0, c1), ("uint160", "uint256", "uint256", "bool"))[3]

    def key(self, c0, c1, tick_spacing):
        return (c0, c1, HOOK_SETS_FEE, tick_spacing, self.address)

    def fee(self, key, zero_for_one):
        """LP fee in hundredths of a bip for a swap in this direction right now."""
        return self.rpc.read(self.address, "getFee((address,address,uint24,int24,address),bool)",
                             ("(address,address,uint24,int24,address)", "bool"), (key, zero_for_one), ("uint24",))[0]

    @staticmethod
    def pool_id(key):
        return keccak(encode(("address", "address", "uint24", "int24", "address"), key))

    def sqrt_price(self, key):
        slot = keccak(self.pool_id(key) + POOLS_SLOT.to_bytes(32, "big"))
        slot0 = self.rpc.read(self.pool_manager, "extsload(bytes32)", ("bytes32",), (slot,), ("uint256",))[0]
        return slot0 & (1 << 160) - 1


def swaps(rpc, pool_manager, pool_id, start, end):
    """Swap events of one pool from block `start` to `end`, oldest first. Amounts are the taker's: negative = paid
    into the pool. Raises when a stretch cannot be read: an unread stretch is not a stretch without swaps."""
    out = []
    for frm in range(start, end + 1, LOG_SPAN):
        to = min(end, frm + LOG_SPAN - 1)
        for log in rpc.call("eth_getLogs", [{"address": pool_manager, "fromBlock": hex(frm), "toBlock": hex(to),
                                             "topics": [SWAP_TOPIC, "0x" + pool_id.hex()]}]):
            a0, a1, sqrt_price, _, _, fee = decode(("int128", "int128", "uint160", "uint128", "int24", "uint24"),
                                                   bytes.fromhex(log["data"][2:]))
            out.append({"block": int(log["blockNumber"], 16), "log": int(log["logIndex"], 16), "tx": log["transactionHash"],
                        "amount0": a0, "amount1": a1, "sqrt_price": sqrt_price, "fee": fee})
    return sorted(out, key=lambda x: (x["block"], x["log"]))


class Sender:
    """Signs price updates for the hook. The gas limit covers the L1 data share on Orbit chains.
    Sends to `send_rpc` first; when that cannot be reached, to the read RPC."""

    def __init__(self, rpc, send_rpc, key, chain_id, hook, gas):
        self.rpc, self.account, self.chain_id, self.hook = rpc, Account.from_key(key), chain_id, hook
        self.send_rpcs = [send_rpc] if send_rpc.url == rpc.url else [send_rpc, rpc]
        self.gas_limit, self.max_fee = int(gas["limit"]), int(gas["max_fee_gwei"] * 1e9)
        self.address = self.account.address

    def write_word(self, word, index=0):
        """Sends `[1 byte word index][32 byte word]` to the hook's fallback. Returns the transaction hash."""
        tx = {"chainId": self.chain_id, "to": self.hook, "value": 0, "type": 2,
              "nonce": int(self.rpc.call("eth_getTransactionCount", [self.address, "latest"]), 16),
              "gas": self.gas_limit, "maxFeePerGas": self.max_fee, "maxPriorityFeePerGas": 0,
              "data": bytes([index]) + word.to_bytes(32, "big")}
        raw = "0x" + self.account.sign_transaction(tx).raw_transaction.hex()
        for i, rpc in enumerate(self.send_rpcs):
            try:
                return rpc.call("eth_sendRawTransaction", [raw], timeout=3 if i + 1 < len(self.send_rpcs) else 5)
            except OSError:
                if i + 1 == len(self.send_rpcs):
                    raise

    def receipt(self, tx_hash):
        r = self.rpc.call("eth_getTransactionReceipt", [tx_hash])
        if r:
            used = int(r["gasUsed"], 16)
            return {"ok": r["status"] == "0x1", "gas_used": used, "fee_eth": used * int(r["effectiveGasPrice"], 16) / 1e18,
                    "block": int(r["blockNumber"], 16)}


def token_info(rpc, token, ui_multiplier):
    """(decimals, units of the underlying per token). Some tokens expose that as uiMultiplier(), scaled by 1e18."""
    decimals = rpc.read(token, "decimals()", out=("uint8",))[0]
    multiplier = rpc.read(token, "uiMultiplier()", out=("uint256",))[0] / 1e18 if ui_multiplier else 1.0
    return decimals, multiplier
