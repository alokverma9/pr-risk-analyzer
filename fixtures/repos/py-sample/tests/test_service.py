from mypkg.service import greet


def test_greet() -> None:
    assert greet("ada") == "ADA"
