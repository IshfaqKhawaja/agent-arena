import unittest

from scheduler.slots import free_slots


class FreeSlots(unittest.TestCase):
    def test_one_person(self):
        self.assertEqual(free_slots([[(600, 660)]], 540, 720), [(540, 600), (660, 720)])

    def test_two_people(self):
        self.assertEqual(free_slots([[(600, 660)], [(690, 700)]], 540, 720), [(540, 600), (660, 690), (700, 720)])


if __name__ == "__main__":
    unittest.main()
