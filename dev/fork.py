"""Local anvil fork with a test key as the hook's updater, to run the bot without real funds.

usage: python dev/fork.py start|stop [--max-age 20] [--port 8555] [--state state/fork]
Forks from FORK_RPC (default: rpc in bot/settings.example.json), writes fork settings into the state folder.
Nothing goes to the real chain."""
import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from eth_abi import encode  # noqa: E402

from bot.chain import Hook, Rpc, selector  # noqa: E402

# anvil's first default account, publicly known
TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
TEST_UPDATER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"


def stop(state="state/fork"):
    pid_file = os.path.join(state, "anvil.pid")
    try:
        with open(pid_file) as f:
            os.kill(int(f.read()), signal.SIGTERM)
    except (OSError, ValueError):
        pass
    if os.path.exists(pid_file):
        os.remove(pid_file)


def start(max_age=20, port=8555, state="state/fork"):
    """Returns the path of the settings file for the fork."""
    with open("bot/settings.example.json") as f:
        s = json.load(f)
    upstream = os.environ.get("FORK_RPC") or s["rpc"]
    anvil = shutil.which("anvil") or os.path.expanduser("~/.foundry/bin/anvil")
    os.makedirs(state, exist_ok=True)
    stop(state)
    url = f"http://127.0.0.1:{port}"
    # anvil would price blocks at its own default, far above the real chain and above the bot's fee cap
    base_fee = int(Rpc(upstream).call("eth_gasPrice"), 16)
    node = subprocess.Popen([anvil, "--fork-url", upstream, "--port", str(port), "--chain-id", str(s["chain_id"]),
                             "--block-time", "1", "--block-base-fee-per-gas", str(base_fee),
                             "--fork-header", "User-Agent: Mozilla/5.0", "--quiet"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    with open(os.path.join(state, "anvil.pid"), "w") as f:
        f.write(str(node.pid))
    rpc = Rpc(url, timeout=60)  # the first reads make anvil fetch state from the real chain, which can be slow
    for _ in range(60):
        try:
            rpc.call("eth_blockNumber")
            break
        except OSError:
            time.sleep(0.5)
    # the owner hands the updater role to the test key, with a short maxAge so expiry shows within seconds
    hook = Hook(rpc, s["hook"], s["pool_manager"])
    owner = rpc.read(hook.address, "owner()", out=("address",))[0]
    p = hook.params()
    data = selector("setParams(uint24,uint24,uint16,address)") + encode(
        ("uint24", "uint24", "uint16", "address"), (p["min_fee"], p["stale_fee"], max_age, TEST_UPDATER))
    rpc.call("anvil_impersonateAccount", [owner])
    for address in (owner, TEST_UPDATER):
        rpc.call("anvil_setBalance", [address, hex(10**18)])
    rpc.call("eth_sendTransaction", [{"from": owner, "to": hook.address, "data": "0x" + data.hex()}])
    rpc.call("anvil_stopImpersonatingAccount", [owner])
    s.update(rpc=url, send_rpc=url, state=state, label="local fork")
    settings = os.path.join(state, "settings.json")
    with open(settings, "w") as f:
        json.dump(s, f, indent=2)
    for _ in range(20):
        if hook.params()["updater"].lower() == TEST_UPDATER.lower():
            return settings
        time.sleep(0.5)
    sys.exit("fork: the updater was not set")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["start", "stop"])
    ap.add_argument("--max-age", type=int, default=20)
    ap.add_argument("--port", type=int, default=8555)
    ap.add_argument("--state", default="state/fork")
    a = ap.parse_args()
    if a.cmd == "stop":
        stop(a.state)
    else:
        settings = start(a.max_age, a.port, a.state)
        print(f"fork on port {a.port}, then:\n"
              f"  EDDA_KEY={TEST_KEY} python -m bot.updater {settings}\n"
              f"  python -m bot.agent {settings}\n  python dashboard/serve.py --state {a.state}\n"
              f"  python -m bot.control start --state {a.state}")
