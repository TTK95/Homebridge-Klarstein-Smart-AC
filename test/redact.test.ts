import { describe, it, expect } from 'vitest';
import { maskId, redactSecret, redactConfig } from '../src/utils/redact';

describe('maskId', () => {
  it('fully masks short ids', () => {
    expect(maskId('abc')).toBe('***');
    expect(maskId('12345678')).toBe('***');
  });

  it('middle-masks long ids, keeping head and tail', () => {
    expect(maskId('bf1234567890abcdef7f3a')).toBe('bf12…7f3a');
  });

  it('returns empty string for empty input', () => {
    expect(maskId('')).toBe('');
  });
});

describe('redactSecret', () => {
  it('marks unset values', () => {
    expect(redactSecret(undefined)).toBe('(not set)');
    expect(redactSecret('')).toBe('(not set)');
    expect(redactSecret(null)).toBe('(not set)');
  });

  it('masks present values', () => {
    expect(redactSecret('super-secret-key')).toBe('***redacted***');
  });
});

describe('redactConfig', () => {
  it('masks secret keys, masks ids, preserves everything else', () => {
    const input = {
      name: 'Living Room AC',
      id: 'bf1234567890abcdef7f3a',
      key: 'topsecretlocalkey',
      ip: '192.168.1.50',
      password: 'hunter2',
      token: 'abc',
      dataPoints: { power: 1, mode: 4 },
      nested: { localKey: 'zzz', deviceId: 'bf1234567890abcdef7f3a' },
    };
    const out = redactConfig(input);

    expect(out.name).toBe('Living Room AC');
    expect(out.ip).toBe('192.168.1.50');
    expect(out.id).toBe('bf12…7f3a');
    expect(out.key).toBe('***redacted***');
    expect(out.password).toBe('***redacted***');
    expect(out.token).toBe('***redacted***');
    expect(out.dataPoints).toEqual({ power: 1, mode: 4 });
    expect(out.nested.localKey).toBe('***redacted***');
    expect(out.nested.deviceId).toBe('bf12…7f3a');
  });

  it('does not mutate the input', () => {
    const input = { key: 'secret' };
    redactConfig(input);
    expect(input.key).toBe('secret');
  });

  it('handles arrays', () => {
    const input = { devices: [{ key: 'a' }, { key: 'b' }] };
    const out = redactConfig(input) as { devices: Array<{ key: string }> };
    expect(out.devices[0].key).toBe('***redacted***');
    expect(out.devices[1].key).toBe('***redacted***');
  });
});
