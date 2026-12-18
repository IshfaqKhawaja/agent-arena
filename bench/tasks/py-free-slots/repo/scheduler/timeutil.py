"""Small helpers for times given as minutes from midnight."""


def hhmm(minutes):
    """Format minutes from midnight as HH:MM."""
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def parse_hhmm(text):
    """Parse HH:MM into minutes from midnight."""
    h, m = text.split(":")
    return int(h) * 60 + int(m)
