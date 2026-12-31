"""Run with python3 -B -m unittest discover -s tests."""
import json
import re
import unittest

from scripts.pack import IPAD_FILES, ROOT, SCRIPTS, check_starters


class DownloadContents(unittest.TestCase):
    def test_every_module_a_download_needs_is_included(self):
        included = {'scripts/' + name + '.mjs' for name in SCRIPTS}
        for shipped in (included, included | IPAD_FILES):
            for name in shipped:
                if not name.endswith(('.mjs', '.js')):
                    continue
                path = ROOT / name
                for found in re.findall(r"""(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]""", path.read_text(encoding='utf-8')):
                    needed = (path.parent / found).resolve().relative_to(ROOT).as_posix()
                    self.assertTrue(needed.startswith('app/') or needed in shipped, f'{name} needs {needed}')
                    self.assertTrue((ROOT / needed).is_file(), needed)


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
