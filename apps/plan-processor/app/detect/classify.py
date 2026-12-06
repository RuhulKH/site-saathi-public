"""Text classes detection keeps (spec 0008, AC-3, AC-6, and AC-25). Anything else is dropped and never returned or logged."""

import re

from app.rules import LABEL_MAX, USE_WORDS

# AC-3: up to 3 letters, an optional "-" or space, 1 to 4 digits, and an optional letter. Only spots numbers on the
# drawing; the draft builder checks a kept number against PLOT_NUMBER_PATTERN as well.
PLOT_NUMBER = re.compile(r"^[A-Za-z]{0,3}[- ]?\d{1,4}[A-Za-z]?$")

# A printed side length: 40', 14'-0", 36'-5.5", also with '' for the inch mark.
PRINTED_LENGTH = re.compile(r"""^(\d{1,4})'(\s*-?\s*(\d{1,2}(\.\d+)?)("|''))?$""")

# Letters spaced one apart, as plans print G A R D E N.
_SPACED_LETTERS = re.compile(r"^(\S )+\S$")


def is_printed_length(text: str) -> bool:
    return PRINTED_LENGTH.match(text.strip()) is not None


def printed_length_feet(text: str) -> float | None:
    """A printed length in feet (36'-6" is 36.5), or None. Inches of 12 or more do not read."""
    match = PRINTED_LENGTH.match(text.strip())
    if match is None:
        return None
    inches = float(match.group(3)) if match.group(3) else 0.0
    if inches >= 12:
        return None
    feet = int(match.group(1)) + inches / 12
    return round(feet, 4) if feet > 0 else None


def plot_number(text: str) -> str | None:
    """The text as a plot number, or None. A printed length never counts, whatever it looks like."""
    candidate = text.strip()
    if not PLOT_NUMBER.match(candidate) or is_printed_length(candidate):
        return None
    return candidate


def use_word(text: str) -> tuple[str, str] | None:
    """
    The area kind and label a whole text object names (AC-6), or None: case ignored, spaces collapsed, and letters
    spaced one apart joined up. The label is the matched text, at most LABEL_MAX characters.
    """
    collapsed = re.sub(r"\s+", " ", text.strip().upper())
    if _SPACED_LETTERS.match(collapsed):
        collapsed = collapsed.replace(" ", "")
    for kind, pattern in USE_WORDS:
        if pattern.match(collapsed):
            return kind, collapsed[:LABEL_MAX]
    return None
