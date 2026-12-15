import { describe, it, expect } from 'vitest';
import { qb, likePattern, renumber } from '../src/utils/sql.js';

describe('sql builder', () => {
  it('rewrites ? placeholders to sequential $n in order', () => {
    const q = qb();
    q.add('a = ? AND b = ?', 1, 'x');
    q.add('c = ANY(?)', ['y', 'z']);
    expect(q.where()).toBe('WHERE a = $1 AND b = $2 AND c = ANY($3)');
    expect(q.params).toEqual([1, 'x', ['y', 'z']]);
  });

  it('throws on placeholder/value mismatch', () => {
    const q = qb();
    expect(() => q.add('a = ? AND b = ?', 1)).toThrow();
    expect(() => q.add('a = ?', 1, 2)).toThrow();
  });

  it('addIf skips falsy conditions', () => {
    const q = qb();
    q.addIf(false, 'a = ?', 1);
    q.addIf(true, 'b = ?', 2);
    expect(q.where()).toBe('WHERE b = $1');
    expect(q.where('AND')).toBe('AND b = $1');
  });

  it('returns empty string when no conditions', () => {
    expect(qb().where()).toBe('');
  });

  it('push appends trailing params (LIMIT/OFFSET)', () => {
    const q = qb();
    q.add('x = ?', 5);
    const [l, o] = q.push(10, 20);
    expect(l).toBe('$2');
    expect(o).toBe('$3');
    expect(q.params).toEqual([5, 10, 20]);
  });

  it('renumber shifts placeholders when splicing scopes', () => {
    expect(renumber('a = $1 AND b = $2', 3)).toBe('a = $4 AND b = $5');
    expect(renumber('TRUE', 3)).toBe('TRUE');
    expect(renumber('a = $1', 0)).toBe('a = $1');
  });

  it('likePattern escapes LIKE wildcards', () => {
    expect(likePattern('100%')).toBe('%100\\%%');
    expect(likePattern('a_b')).toBe('%a\\_b%');
  });
});
