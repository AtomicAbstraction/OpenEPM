import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from scripts import build_openepm_public_root as public_root


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "deploy/release/public-repository.manifest.json"


class PublicRootTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Exercise the real clean-source packager without requiring developers
        # to stage or commit their working checkout merely to run this test.
        # Only current manifest-selected source is copied; no runtime/private
        # directories, package caches or the checkout's Git metadata enter it.
        temporary = tempfile.TemporaryDirectory(prefix='openepm-public-root-test-')
        cls.addClassCleanup(temporary.cleanup)
        cls.root = Path(temporary.name)
        _, source_manifest, repository_paths, _, _ = public_root.load_public_manifest(MANIFEST)
        _, source_paths = public_root.load_manifest(source_manifest)
        required = source_paths + repository_paths
        selected = subprocess.check_output([
            'git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
            '--', *required], cwd=ROOT).split(b'\0')
        names = sorted({name for value in selected if value
                        for name in [value.decode('utf-8')]
                        if (ROOT / name).is_file() or (ROOT / name).is_symlink()})
        for name in names:
            source = ROOT / name
            if public_root.forbidden(name):
                raise AssertionError(f'Private source selected by test fixture: {name}')
            if not source.is_file() or source.is_symlink():
                raise AssertionError(f'Invalid source fixture input: {name}')
            target = cls.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        for path in required:
            if not any(name == path or name.startswith(path + '/') for name in names):
                raise AssertionError(f'Missing current manifest input: {path}')
        subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', 'init', '-q'], cwd=cls.root, check=True)
        subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', 'add', '--force', '--', '.'], cwd=cls.root, check=True)
        subprocess.run(['git', '-c', 'user.name=Open EPM test fixture',
            '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
            '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Current public source fixture'],
            cwd=cls.root, check=True)

    def test_public_ci_dependencies_are_selected(self):
        _, files = public_root.selected_files(self.root, MANIFEST)
        selected = {item.path for item in files}
        self.assertTrue(public_root.CI_REQUIRED_PATHS <= selected)

    def test_public_ci_dependency_omission_is_rejected(self):
        value = json.loads(MANIFEST.read_text(encoding="utf-8"))
        value["repositoryPaths"].remove("requirements-dev.txt")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            path.write_text(json.dumps(value), encoding="utf-8")
            with self.assertRaisesRegex(
                    public_root.SourcePackageError,
                    "public CI workflow dependencies are absent"):
                public_root.selected_files(self.root, path)


if __name__ == "__main__":
    unittest.main()
