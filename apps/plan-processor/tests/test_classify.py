import pytest

from app.detect.classify import is_printed_length, plot_number, printed_length_feet, use_word


@pytest.mark.parametrize("text", ["45", "01", "A-12", "AB 7", "ABC1234", "12B", " 103 "])
def test_spots_plot_numbers(text: str) -> None:
    assert plot_number(text) == text.strip()


@pytest.mark.parametrize(
    "text", ["14'-0\"", "40'", "ABCD1", "12345", "ROAD", "12.0 MT WIDE ROAD", "(M) 9898410440", "1-2-3", ""]
)
def test_ignores_everything_else(text: str) -> None:
    assert plot_number(text) is None


@pytest.mark.parametrize("text", ["14'-0\"", "36'-5\"", "40'", "21' 3\"", "30'-5.5\"", "14'-0''"])
def test_spots_printed_lengths(text: str) -> None:
    assert is_printed_length(text)


@pytest.mark.parametrize(
    ("text", "feet"),
    [
        ("14'-0\"", 14.0),
        ("36'-6\"", 36.5),
        ("40'", 40.0),
        ("21' 3\"", 21.25),
        ("30'-5.5\"", 30.4583),
        ("14'-0''", 14.0),
    ],
)
def test_reads_printed_lengths_in_feet(text: str, feet: float) -> None:
    assert printed_length_feet(text) == feet


@pytest.mark.parametrize("text", ["14'-12\"", "0'", "14", "ROAD"])
def test_refuses_lengths_that_do_not_read(text: str) -> None:
    assert printed_length_feet(text) is None


@pytest.mark.parametrize(
    ("text", "kind", "label"),
    [
        ("12.0 MT WIDE ROAD", "road", "12.0 MT WIDE ROAD"),
        ("7.50  mt wide  road", "road", "7.50 MT WIDE ROAD"),
        ("9 M. WIDE ROAD", "road", "9 M. WIDE ROAD"),
        ("G A R D E N", "garden", "GARDEN"),
        ("Garden", "garden", "GARDEN"),
        ("PARKING", "amenity", "PARKING"),
        ("CHIDREN PLAY AREA", "amenity", "CHIDREN PLAY AREA"),
        ("PLAY AREA", "amenity", "PLAY AREA"),
    ],
)
def test_spots_use_words(text: str, kind: str, label: str) -> None:
    assert use_word(text) == (kind, label)


@pytest.mark.parametrize(
    "text", ["KRISHNA/THIKARIA MAIN ROAD", "LAY OUT PLAN", "GARDEN FACING", "ROAD", "ENTRY", "Ar. yash Patel"]
)
def test_keeps_no_other_text_as_a_use_word(text: str) -> None:
    """AC-6 and AC-25: text that matches no pattern is never kept, even inside an area."""
    assert use_word(text) is None
