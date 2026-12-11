"""Inspect public authoring types in the SDK installed beside this script.

Standalone standard-library code so deployment can run the same collector in
an older immutable SDK image without replacing any package in that image.
"""
from hashlib import sha256
import inspect
import hmac
import json
from pathlib import Path
import re

FORMAT = 'openepm-sdk-authoring-inventory-v1'
MODULES = frozenset({'authoring','model','member_lists','selections','effects',
                    'calculated_members','aggregates','views','decisions','lifecycle'})
MAX_BYTES = 1024 * 1024


def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False)


def signature(value, *, bound=False):
    result = inspect.signature(value, follow_wrapped=False, eval_str=False)
    if bound:
        parameters = list(result.parameters.values())
        if parameters and parameters[0].name in ('self','cls'):
            result = result.replace(parameters=parameters[1:])
    text = str(result)
    if len(text)>4096 or re.search(r'\bat 0x[0-9a-fA-F]+\b',text):
        raise ValueError('SDK_AUTHORING_SIGNATURE_NOT_STABLE')
    return text


def documentation(value):
    return (inspect.getdoc(value) or '').split('\n\n',1)[0][:512]


def collect():
    import openepm
    root=Path(openepm.__file__).resolve().parent
    files=sorted(root.rglob('*.py'))
    if not files or len(files)>256 or sum(p.stat().st_size for p in files)>8*1024*1024:
        raise ValueError('SDK_AUTHORING_SOURCE_BOUNDS')
    if any(p.is_symlink() for p in files):raise ValueError('SDK_AUTHORING_SOURCE_SYMLINK')
    sources={str(p.relative_to(root)):sha256(p.read_bytes()).hexdigest() for p in files}
    classes={}
    for name in sorted(set(openepm.__all__)):
        cls=inspect.getattr_static(openepm,name)
        if not inspect.isclass(cls) or cls.__module__ not in {'openepm.'+m for m in MODULES}:
            continue
        members={}
        for member in sorted(dir(cls)):
            if member.startswith('_'):continue
            value=inspect.getattr_static(cls,member)
            kind='method';bound=True
            if isinstance(value,staticmethod):value=value.__func__;kind='static';bound=False
            elif isinstance(value,classmethod):value=value.__func__;kind='class'
            elif isinstance(value,property):
                members[member]={'kind':'property','documentation':documentation(value)}
                continue
            if not inspect.isfunction(value):continue
            members[member]={'kind':kind,'signature':signature(value,bound=bound),
                             'documentation':documentation(value)}
        if len(members)>128:raise ValueError('SDK_AUTHORING_MEMBER_BOUNDS')
        classes[name]={'signature':signature(cls),'documentation':documentation(cls),'members':members}
    if not classes or len(classes)>128:raise ValueError('SDK_AUTHORING_CLASS_BOUNDS')
    result={'format':FORMAT,'sdkVersion':str(openepm.__version__),
            'sourceDigest':sha256(canonical(sources).encode('ascii')).hexdigest(),'classes':classes}
    raw=canonical(result).encode('ascii')
    if len(raw)>MAX_BYTES:raise ValueError('SDK_AUTHORING_INVENTORY_BOUNDS')
    result['digest']=sha256(raw).hexdigest()
    validate_inventory(result)
    return result


def validate_inventory(value):
    """Validate inert, bounded descriptors; never evaluate signatures or docs."""
    def fail():raise ValueError('SDK_AUTHORING_INVENTORY_INVALID')
    def text(value,maximum):
        return type(value) is str and len(value)<=maximum and '\x00' not in value
    def digest(value):return type(value) is str and re.fullmatch(r'[0-9a-f]{64}',value) is not None
    def name(value):return type(value) is str and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,99}',value) is not None
    if (type(value) is not dict or set(value)!={'format','sdkVersion','sourceDigest','classes','digest'}
            or value['format']!=FORMAT or not text(value['sdkVersion'],100)
            or not digest(value['sourceDigest']) or not digest(value['digest'])
            or type(value['classes']) is not dict or not 1<=len(value['classes'])<=128):fail()
    for key,cls in value['classes'].items():
        if (not name(key) or type(cls) is not dict or set(cls)!={'signature','documentation','members'}
                or not text(cls['signature'],4096) or not text(cls['documentation'],512)
                or type(cls['members']) is not dict or len(cls['members'])>128):fail()
        for key,member in cls['members'].items():
            if not name(key) or type(member) is not dict:fail()
            kind=member.get('kind')
            if kind=='property':
                if set(member)!={'kind','documentation'}:fail()
            elif kind in ('method','class','static'):
                if set(member)!={'kind','signature','documentation'} or not text(member['signature'],4096):fail()
            else:fail()
            if not text(member['documentation'],512):fail()
    raw=canonical({k:v for k,v in value.items() if k!='digest'}).encode('ascii')
    if (len(canonical(value).encode('ascii'))+1>MAX_BYTES
            or not hmac.compare_digest(sha256(raw).hexdigest(),value['digest'])):fail()
    return value


def inventory_schema():
    """The same bounded inert descriptor shape for public native reads."""
    def obj(properties):
        return {'type':'object','properties':properties,'required':list(properties),'additionalProperties':False}
    text=lambda limit:{'type':'string','maxLength':limit}
    digest={'type':'string','pattern':'^[0-9a-f]{64}$'}
    named=lambda item:{'type':'object','maxProperties':128,
        'propertyNames':{'pattern':'^[A-Za-z][A-Za-z0-9_]{0,99}$'},'additionalProperties':item}
    member={'oneOf':[obj({'kind':{'enum':['method','class','static']},'signature':text(4096),'documentation':text(512)}),
                     obj({'kind':{'const':'property'},'documentation':text(512)})]}
    classes=named(obj({'signature':text(4096),'documentation':text(512),'members':named(member)}))
    classes['minProperties']=1
    return obj({'format':{'const':FORMAT},'sdkVersion':text(100),'sourceDigest':digest,'classes':classes,'digest':digest})


if __name__=='__main__':print(canonical(collect()))
