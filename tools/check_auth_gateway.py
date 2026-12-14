#!/usr/bin/env python3
"""Check public ACS auth response contracts without credentials or email sends.

Run against the public origin and, separately on the VPS, its direct backend.
Only empty login requests are sent. No cookies, passwords, codes or tokens are
read, recorded or transmitted. A non-JSON error is a failed API contract.
"""
import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


CHECKS = (
    ('GET', '/api/me', None, 401, 'unauthenticated'),
    ('POST', '/api/login', {}, 400, 'missing_credentials'),
    ('POST', '/api/login/verify', {}, 400, 'missing_fields'),
)


def check(base, timeout=10):
    origin = urllib.parse.urlsplit(base)
    if origin.scheme not in ('https', 'http') or not origin.netloc or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ('', '/'):
        raise ValueError('--base must be an HTTP(S) origin without credentials or a path')
    opener = urllib.request.build_opener(NoRedirect())
    results = []
    for method, route, body, expected_status, expected_error in CHECKS:
        request = urllib.request.Request(base.rstrip('/') + route, method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={'Accept': 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'ACS-auth-contract-check/1'})
        try:
            try:
                response = opener.open(request, timeout=timeout)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                content_type = response.headers.get('Content-Type', '')
                payload = response.read(65536)
                try:
                    parsed = json.loads(payload)
                except (ValueError, UnicodeDecodeError):
                    parsed = None
                error_code = parsed.get('error') if isinstance(parsed, dict) else None
                results.append({'path': route, 'status': response.status, 'content_type': content_type,
                    'error': error_code, 'ok': response.status == expected_status and
                    'application/json' in content_type.lower() and error_code == expected_error})
        except (OSError, urllib.error.URLError) as error:
            # Exception text can include infrastructure details; emit only the type.
            results.append({'path': route, 'ok': False, 'transport_error': type(error).__name__})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', default='https://radio.rtymirea.ru')
    parser.add_argument('--timeout', type=float, default=10)
    args = parser.parse_args()
    try:
        results = check(args.base, args.timeout)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps({'base': args.base, 'ok': all(item['ok'] for item in results), 'checks': results}, ensure_ascii=False, indent=2))
    return 0 if all(item['ok'] for item in results) else 1


if __name__ == '__main__':
    sys.exit(main())
