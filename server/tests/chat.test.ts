import { describe, expect, it } from 'vitest';
import { containsBlockedAbuse } from '../src/chat';

describe('chat moderation blocklist', () => {
  it('blocks punctuation and common number substitutions without blocking normal match chat', () => {
    expect(containsBlockedAbuse('f.u.c.k')).toBe(true);
    expect(containsBlockedAbuse('sh1t')).toBe(true);
    expect(containsBlockedAbuse('Great shot, what a finish!')).toBe(false);
  });
});
