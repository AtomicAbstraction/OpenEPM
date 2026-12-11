"""Deployment-owned SDK inventories, bound to immutable builder images.

Application services consume inert data only. They never inspect Docker or
execute source in order to provide authoring guidance.
"""
import json
from pathlib import Path
import re

from openepm.sdk_inventory import MAX_BYTES, inventory_schema, validate_inventory

CATALOG_FORMAT = 'openepm-python-authoring-catalog-v1'
MAX_IMAGES = 16
IMAGE = re.compile(r'(?:[^@\s]+@)?sha256:[0-9a-f]{64}\Z')


def load_authoring_catalog(path):
    target=Path(path)
    try:
        if (not target.is_file() or target.is_symlink()
                or not 0<target.stat().st_size<=MAX_IMAGES*(MAX_BYTES+1024)):
            raise ValueError('PYTHON_AUTHORING_CATALOG_UNAVAILABLE')
        with target.open('rb') as stream:
            raw=stream.read(MAX_IMAGES*(MAX_BYTES+1024)+1)
        if len(raw)>MAX_IMAGES*(MAX_BYTES+1024):
            raise ValueError('PYTHON_AUTHORING_CATALOG_INVALID')
    except OSError:raise ValueError('PYTHON_AUTHORING_CATALOG_UNAVAILABLE') from None
    try:value=json.loads(raw)
    except (ValueError,UnicodeError):raise ValueError('PYTHON_AUTHORING_CATALOG_INVALID') from None
    if (type(value) is not dict or set(value)!={'format','images'}
            or value['format']!=CATALOG_FORMAT or type(value['images']) is not list
            or len(value['images'])>MAX_IMAGES):
        raise ValueError('PYTHON_AUTHORING_CATALOG_INVALID')
    images={}
    for entry in value['images']:
        if (type(entry) is not dict or set(entry)!={'image','inventory'}
                or type(entry['image']) is not str or not IMAGE.fullmatch(entry['image'])
                or entry['image'] in images):raise ValueError('PYTHON_AUTHORING_CATALOG_INVALID')
        images[entry['image']]=validate_inventory(entry['inventory'])
    return images


def environment_authoring(db, scope, environment_id, state_token, approved_profiles):
    """Call only inside an already-authorized environment/source read cut."""
    result={'environmentId':environment_id,'environmentStateToken':state_token,
            'available':False,'inventory':None}
    row=db.execute('''SELECT image_digest FROM epm.python_environment_definition
        WHERE workspace_id=%s AND application_id=%s AND environment_id=%s
        AND state_token=%s AND status='Active' ''',
        (scope.workspace_id,scope.application_id,environment_id,state_token)).fetchone()
    if row is None:return result
    matches=[]
    for profile in approved_profiles:
        if profile.image_digest==row['image_digest']:
            inventory=profile.authoring_inventory()
            if inventory is not None:matches.append(inventory)
    if not matches:return result
    if len({item['digest'] for item in matches})!=1:
        raise ValueError('PYTHON_AUTHORING_CATALOG_CONFLICT')
    return {**result,'available':True,'inventory':matches[0]}


def environment_authoring_schema():
    fields={'environmentId':{'type':'string','minLength':1,'maxLength':200},
        'environmentStateToken':{'type':'string','pattern':'^[0-9a-f]{64}$'},
        'available':{'type':'boolean'},'inventory':{'anyOf':[inventory_schema(),{'type':'null'}]}}
    return {'type':'object','properties':fields,'required':list(fields),'additionalProperties':False,
            'allOf':[{'if':{'properties':{'available':{'const':True}}},
                      'then':{'properties':{'inventory':inventory_schema()}},
                      'else':{'properties':{'inventory':{'type':'null'}}}}]}
