"""A set of events and the agenda over a period."""

from .expand import occurrences


class Calendar:
    def __init__(self, events=()):
        self.events = list(events)

    def add(self, event):
        self.events.append(event)
        return event

    def agenda(self, start, end):
        """(occurrence start, title) for every occurrence of every event in the window, sorted by
        start, then title."""
        out = []
        for ev in self.events:
            for d in occurrences(ev, start, end):
                out.append((d, ev.title))
        return sorted(out)

    def busy_days(self, start, end):
        """The distinct days with at least one occurrence starting in the window."""
        return sorted({d.date() for d, _ in self.agenda(start, end)})
