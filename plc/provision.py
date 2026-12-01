"""Provision only the isolated OpenPLC test service; the adapter has no API credentials."""
import asyncio
import os
from pathlib import Path

import httpx


async def main():
    async with httpx.AsyncClient(base_url='https://openplc:8443', verify=False, timeout=30) as client:
        credentials = {'username': 'plc-test', 'password': os.environ['ADMIN_INITIAL_PASSWORD']}
        result = await client.post('/api/create-user', json=credentials | {'role': 'engineer'})
        if result.status_code not in (200, 201, 400, 401, 409):
            result.raise_for_status()
        result = await client.post('/api/login', json=credentials)
        result.raise_for_status()
        client.headers['Authorization'] = 'Bearer ' + result.json()['access_token']
        version = await client.get('/api/version')
        print('OpenPLC version:', version.json())
        with Path('/plc/program.zip').open('rb') as archive:
            result = await client.post('/api/upload-file', files={'file': ('program.zip', archive, 'application/zip')})
        result.raise_for_status()
        print('Upload:', result.json())
        for _ in range(150):
            result = await client.get('/api/compilation-status')
            result.raise_for_status()
            data = result.json()
            if data['status'] in ('SUCCESS', 'FAILED'):
                print('Compilation:', data)
                assert data['status'] == 'SUCCESS'
                break
            await asyncio.sleep(2)
        else:
            raise TimeoutError('OpenPLC program compilation did not complete')
        # Provisioning owns startup; source inspection shows v4.4.0 does not auto-start after upload.
        result = await client.get('/api/start-plc')
        result.raise_for_status()
        print('Provisioned start:', result.json())
        await asyncio.sleep(3)
        result = await client.get('/api/status')
        result.raise_for_status()
        print('Status:', result.json())
        assert result.json()['status'] in ('RUNNING', 'STATUS:RUNNING')


asyncio.run(main())
