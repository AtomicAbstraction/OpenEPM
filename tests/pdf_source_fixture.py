"""Synthetic inert PDF bytes plus client-side extraction fixtures."""
from hashlib import sha256
import json

from epm_core.postgres_policy_client_pdf import SCHEMA_VERSION


def text_pdf(lines: list[str], *, encrypted: bool = False) -> bytes:
    marker = b'encrypted' if encrypted else b'plain'
    # The fixed core deliberately never parses these bytes. Lines are retained
    # only so separate fixtures with different source content have distinct
    # document hashes.
    return (b'%PDF-1.7\n% openepm inert fixture ' + marker + b'\n' +
            '\n'.join(lines).encode('utf-8') + b'\n%%EOF\n')


def client_extraction(pdf: bytes, artifact_id: str,
                      pages: list[str]) -> bytes:
    manifest = {'schemaVersion': SCHEMA_VERSION,
        'documentArtifactId': artifact_id,
        'documentSha256': sha256(pdf).hexdigest(),
        'extractor': {'name': 'openepm-test-client', 'version': '1.0'},
        'pages': [{'page': index, 'text': text,
                   'textSha256': sha256(text.encode()).hexdigest()}
                  for index, text in enumerate(pages, 1)]}
    return json.dumps(manifest, separators=(',', ':'),
                      sort_keys=True).encode()
