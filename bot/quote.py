"""Price <-> 24-bit quote field of the edda hook.

Field layout: bits 0..13 mid (index, 0.1 bp steps around the base price), bits 14..23 half spread (0.1 bp).
Hook prices currency1 per currency0, so if the token sorts above the quote token the price is inverted."""
from fractions import Fraction

ONE, STEP = 10**18, 10**13
MID_FLOOR = ONE - 8192 * STEP
MAX_HALF = 1023
DATA_BITS = 224


def hook_targets(field):
    """Bid/ask as multiple of the base price, same integer math as EddaHook._targets."""
    mid = MID_FLOOR + (field & 0x3FFF) * STEP
    half = ((field >> 14) & 0x3FF) * STEP
    return mid * (ONE - half) // ONE, -(-mid * (ONE + half) // ONE)


class Pair:
    def __init__(self, token, quote_token, token_decimals, quote_decimals, sqrt_base, shift):
        self.token_is_0 = int(token, 16) < int(quote_token, 16)
        self.shift, self.token_decimals, self.quote_decimals = shift, token_decimals, quote_decimals
        base = Fraction(sqrt_base**2, 2**192)  # raw currency1 per raw currency0
        self.scale = Fraction(10**token_decimals, 10**quote_decimals)
        # price per token = k * multiple (token is currency0) or k / multiple (token is currency1)
        self.k = base * self.scale if self.token_is_0 else self.scale / base

    def price_at(self, sqrt_price):
        """Pool price -> quote currency per token."""
        raw = Fraction(sqrt_price**2, 2**192)
        return float(raw * self.scale if self.token_is_0 else self.scale / raw)

    def fill(self, amount0, amount1):
        """Swap from the LP side: (buy/sell, tokens, price per token)."""
        ours = (-amount0, -amount1) if self.token_is_0 else (-amount1, -amount0)  # token, quote currency
        qty, cash = ours[0] / 10**self.token_decimals, ours[1] / 10**self.quote_decimals
        return ("buy" if qty > 0 else "sell"), abs(qty), abs(cash / qty) if qty else None

    def quote(self, field):
        """(bid, ask) per token for a field."""
        bid, ask = (Fraction(m, ONE) for m in hook_targets(field))
        return (self.k * bid, self.k * ask) if self.token_is_0 else (self.k / ask, self.k / bid)

    def field(self, fair, margin):
        """Mid at fair, smallest spread with bid <= fair * (1 - margin) and ask >= fair * (1 + margin).
        None if fair is out of range or the spread doesn't fit."""
        fair, margin = Fraction(fair), Fraction(margin)
        multiple = fair / self.k if self.token_is_0 else self.k / fair
        index = round((multiple * ONE - MID_FLOOR) / STEP)
        if not 0 < index < 1 << 14:
            return None
        for half in range(max(0, int(margin * 100_000) - 2), MAX_HALF + 1):
            field = index | half << 14
            bid, ask = self.quote(field)
            if bid <= fair * (1 - margin) and ask >= fair * (1 + margin):
                return field
        return None


def build_word(pairs, fields):
    """Packs all fields into one word. Every pair needs a field: a write replaces the whole word,
    and an empty field means a quote 8 % off the base with zero spread."""
    word = 0
    for pair, field in zip(pairs, fields):
        if not field or field >> 24:
            raise ValueError("pair without a valid field")
        word |= field << pair.shift
    if word >> DATA_BITS - 2:  # top 34 bits of the 256 stay zero, see EddaHook.fallback
        raise ValueError("word too wide")
    return word


def field_of(word, shift):
    return word >> shift & 0xFFFFFF
