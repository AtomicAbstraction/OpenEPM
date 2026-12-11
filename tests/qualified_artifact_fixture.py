"""Immutable, no-build/no-pull services for disposable qualification only."""
import json
import os
from pathlib import Path
import re


def freeze(base, directory, application_image, database_image, *, run):
    if (os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE') != '1'
            or not base[2].startswith('epm-signed-')
            or any(not re.fullmatch(r'sha256:[0-9a-f]{64}', image)
                   for image in (application_image,database_image))):
        raise ValueError('Exact disposable qualification images required')
    config = json.loads(run(base+['--profile','*','config','--format','json']))
    images = {}
    lines = ['services:']
    for name,specification in config['services'].items():
        if not re.fullmatch(r'[a-z][a-z0-9-]*',name):
            raise ValueError('Unexpected qualification service')
        original=specification.get('image')
        if original not in ('openepm-postgres-v2:local','openepm-postgres-db:local'):
            raise ValueError('Unexpected qualification image')
        image=database_image if original=='openepm-postgres-db:local' else application_image
        images[name]=image
        lines += [f'  {name}:',f'    image: {image}',
            '    build: !reset null','    pull_policy: never']
    override=Path(directory)/'qualified-images.yaml'
    override.write_text('\n'.join(lines)+'\n')
    base += ['-f',str(override)]
    effective=json.loads(run(base+['--profile','*','config','--format','json']))
    for name,image in images.items():
        specification=effective['services'][name]
        if (specification.get('build') or specification.get('image')!=image
                or specification.get('pull_policy')!='never'):
            raise AssertionError('Qualified service still permits build/pull or changed image')
    # Exact IDs already bind every service. Creating extra local tags adds no
    # execution or recovery guarantee and leaves unused aliases after the run.
    return images


def frozen_runner(run):
    def command(argv):
        argv=list(argv)
        if argv[0]=='docker-compose':
            if '--build' in argv or 'build' in argv:
                raise RuntimeError('Qualified artifacts cannot be rebuilt')
            if 'up' in argv and '--no-build' not in argv:
                argv.insert(argv.index('up')+1,'--no-build')
        elif (argv[:2] in (['docker','build'],['docker','buildx'])
                or argv[:3]==['docker','image','build']):
            raise RuntimeError('Qualified artifacts cannot be rebuilt')
        return run(argv)
    return command


def observed_images(factory, services, expected, *, run):
    result={}
    for service in services:
        identity=factory('ps','--all','-q',service)
        if not re.fullmatch(r'[0-9a-f]{12,64}',identity):
            raise AssertionError('Expected exactly one qualified service container')
        actual=run(['docker','inspect','-f','{{.Image}}',identity])
        if actual!=expected[service]:
            raise AssertionError('Running service differs from the qualified image')
        result[service]=actual
    return result
