"""Find the times when everyone is free."""


def free_slots(busy, day_start, day_end, min_minutes=0):
    """Free (start, end) intervals within [day_start, day_end) when nobody in `busy` is busy."""
    if day_start > day_end:
        raise ValueError("day_start is after day_end")
    blocks = []
    for calendar in busy:
        for start, end in calendar:
            if start > end:
                raise ValueError(f"interval ({start}, {end}) ends before it starts")
            start, end = max(start, day_start), min(end, day_end)
            if start < end:
                blocks.append((start, end))
    blocks.sort()
    free = []
    cursor = day_start
    for start, end in blocks:
        if start > cursor:
            free.append((cursor, start))
        cursor = max(cursor, end)
    if cursor < day_end:
        free.append((cursor, day_end))
    return [(s, e) for s, e in free if e - s > 0 and e - s >= min_minutes]
