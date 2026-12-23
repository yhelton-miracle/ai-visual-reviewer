import { describe, expect, it } from 'vitest';
import { isPrivateAddress, unsafeUrlReason } from '../src/net.ts';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe('unsafeUrlReason', () => {
  const dns: Record<string, string[]> = {
    'preview.vercel.app': ['76.76.21.21'],
    'rebind.example': ['76.76.21.21', '10.0.0.5'],
    'meta.example': ['169.254.169.254'],
  };
  const lookup = async (h: string) => {
    const a = dns[h];
    if (!a) throw new Error('ENOTFOUND');
    return a;
  };

  it('accepts public hosts', async () => {
    expect(await unsafeUrlReason('https://preview.vercel.app/x', lookup)).toBeNull();
    expect(await unsafeUrlReason('http://8.8.8.8:8080', lookup)).toBeNull();
  });

  it('refuses private, local, odd-scheme and unresolvable URLs', async () => {
    expect(await unsafeUrlReason('http://localhost:5174', lookup)).toMatch(/local host name/);
    expect(await unsafeUrlReason('http://127.0.0.1', lookup)).toMatch(/private/);
    expect(await unsafeUrlReason('http://[::1]:80', lookup)).toMatch(/private/);
    expect(await unsafeUrlReason('http://meta.example/latest', lookup)).toMatch(/169\.254/);
    expect(await unsafeUrlReason('http://rebind.example', lookup)).toMatch(/10\.0\.0\.5/);
    expect(await unsafeUrlReason('file:///etc/passwd', lookup)).toMatch(/http/);
    expect(await unsafeUrlReason('https://user:pw@preview.vercel.app', lookup)).toMatch(/credentials/);
    expect(await unsafeUrlReason('https://nope.example', lookup)).toMatch(/resolve/);
    expect(await unsafeUrlReason('https://db.internal', lookup)).toMatch(/local/);
  });
});
