"""Collect inert SDK guidance from deployment-approved immutable images.

Run during deployment preparation, never in an application request. Requires
the same gVisor runtime as Python plan builds; has no database or network access.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

from epm_core.python_authoring_inventory import CATALOG_FORMAT, MAX_IMAGES
from epm_core.python_build_deployment import load_approved_profiles_file
from openepm.sdk_inventory import MAX_BYTES, canonical, validate_inventory


def collect_image(image, *, context=None, timeout=60):
    from epm_core.python_authoring_inventory import IMAGE
    if not isinstance(image, str) or not IMAGE.fullmatch(image):
        raise ValueError('PYTHON_AUTHORING_IMAGE_INVALID')
    docker = ['docker'] + (['--context', context] if context else [])
    name = 'openepm-sdk-inventory-' + uuid.uuid4().hex
    collector = Path(__file__).resolve().parents[1] / 'openepm/sdk_inventory.py'
    command = [*docker, 'run', '--rm', '-i', '--name', name, '--runtime', 'runsc',
        '--network', 'none', '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--memory', '512m', '--cpus', '1',
        '--pids-limit', '64', '--user', '10001:10001',
        '-e', 'PYTHONDONTWRITEBYTECODE=1', '--pull', 'never',
        '--entrypoint', 'python3', image, '-']
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
        try:
            subprocess.run(command, input=collector.read_bytes(), stdout=output,
                           stderr=errors, timeout=timeout, check=True)
            if not 0 < output.tell() <= MAX_BYTES:
                raise ValueError('SDK_AUTHORING_INVENTORY_BOUNDS')
            output.seek(0)
            return validate_inventory(json.load(output))
        finally:
            # Also remove a timed-out container; only this run's random name.
            subprocess.run([*docker, 'rm', '-f', name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=15, check=False)


def collect_catalog(profiles, *, context=None):
    images = sorted({profile.image for profile in profiles})
    if not 1 <= len(images) <= MAX_IMAGES:
        raise ValueError('PYTHON_AUTHORING_CATALOG_IMAGE_BOUNDS')
    return {'format': CATALOG_FORMAT, 'images': [
        {'image': image, 'inventory': collect_image(image, context=context)}
        for image in images]}


def write_catalog(path, value):
    path = Path(path)
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError('PYTHON_AUTHORING_CATALOG_OUTPUT_INVALID')
    descriptor, temporary = tempfile.mkstemp(prefix='.sdk-inventory-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w', encoding='ascii') as stream:
            stream.write(canonical(value) + '\n')
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), 0o644)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profiles', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--docker-context')
    args = parser.parse_args()
    value = collect_catalog(load_approved_profiles_file(str(args.profiles)),
                            context=args.docker_context)
    write_catalog(args.output, value)
    print(json.dumps({'images': len(value['images']), 'output': str(args.output),
                      'inventoryDigests': [item['inventory']['digest'] for item in value['images']]}))


if __name__ == '__main__':
    main()
