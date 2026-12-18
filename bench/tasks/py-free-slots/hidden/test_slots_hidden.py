import copy
import unittest

from scheduler.slots import free_slots


class Hidden(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(free_slots([[(600, 660)]], 540, 720), [(540, 600), (660, 720)])

    def test_nobody_busy(self):
        self.assertEqual(free_slots([[], []], 540, 600), [(540, 600)])

    def test_touching_blocks_merge(self):
        self.assertEqual(free_slots([[(600, 630)], [(630, 660)]], 540, 720), [(540, 600), (660, 720)])

    def test_overlap_same_person_unsorted(self):
        self.assertEqual(free_slots([[(650, 700), (600, 660)]], 540, 720), [(540, 600), (700, 720)])

    def test_half_open_edges(self):
        self.assertEqual(free_slots([[(540, 600)]], 540, 660), [(600, 660)])

    def test_clipped_at_day_edges(self):
        self.assertEqual(free_slots([[(500, 560), (700, 800)]], 540, 720), [(560, 700)])

    def test_outside_day_ignored(self):
        self.assertEqual(free_slots([[(100, 200), (900, 1000)]], 540, 720), [(540, 720)])

    def test_empty_interval_ignored(self):
        self.assertEqual(free_slots([[(600, 600)]], 540, 720), [(540, 720)])

    def test_bad_interval(self):
        with self.assertRaises(ValueError):
            free_slots([[(700, 600)]], 540, 720)

    def test_bad_day(self):
        with self.assertRaises(ValueError):
            free_slots([[]], 720, 540)

    def test_min_minutes_drops_short(self):
        self.assertEqual(free_slots([[(560, 600)], [(615, 700)]], 540, 720, min_minutes=20), [(540, 560), (700, 720)])

    def test_min_minutes_exact_is_kept(self):
        self.assertEqual(free_slots([[(560, 700)]], 540, 720, min_minutes=20), [(540, 560), (700, 720)])

    def test_fully_busy(self):
        self.assertEqual(free_slots([[(500, 800)]], 540, 720), [])

    def test_empty_day(self):
        self.assertEqual(free_slots([[]], 600, 600), [])

    def test_input_unchanged(self):
        busy = [[(650, 700), (600, 660)], [(100, 900)]]
        before = copy.deepcopy(busy)
        free_slots(busy, 540, 720)
        self.assertEqual(busy, before)

    def test_returns_tuples(self):
        out = free_slots([[[600, 660]]], 540, 720)
        self.assertTrue(all(isinstance(x, tuple) for x in out))


if __name__ == "__main__":
    unittest.main()
