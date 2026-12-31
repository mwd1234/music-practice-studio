"""Run with python3 -B -m unittest discover -s tests."""
import json
import unittest

from scripts.pack import ROOT, check_starters


class StarterPackaging(unittest.TestCase):
    def setUp(self):
        self.files = {p.relative_to(ROOT).as_posix(): p.read_bytes()
                      for p in (ROOT / 'app/songs').glob('*.json') if p.is_file() and not p.is_symlink()}
        self.files['scripts/starter-pieces.json'] = (ROOT / 'scripts/starter-pieces.json').read_bytes()

    def check(self):
        check_starters(self.files, self.files.__getitem__)

    def test_only_public_scores(self):
        self.check()
        self.files['app/songs/extra.json'] = b'{}'
        with self.assertRaisesRegex(ValueError, 'unexpected'):
            self.check()
        del self.files['app/songs/extra.json']
        del self.files['app/songs/fur-elise-full.json']
        with self.assertRaisesRegex(ValueError, 'Missing'):
            self.check()

    def test_short_and_full_editions_cannot_be_swapped(self):
        self.files['app/songs/fur-elise.json'] = self.files['app/songs/fur-elise-full.json']
        with self.assertRaisesRegex(ValueError, 'score ID'):
            self.check()

    def test_index_cannot_redirect_an_approved_piece(self):
        index = json.loads(self.files['app/songs/index.json'])
        index[0]['file'] = 'songs/extra.json'
        self.files['app/songs/index.json'] = json.dumps(index)
        with self.assertRaisesRegex(ValueError, 'catalogue'):
            self.check()
