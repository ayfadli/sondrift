import { expect, it } from 'vitest';
import { afterKey, LAST } from './keys';

it('goes forward and back with the arrows, and stays at the ends', () => {
  expect([0, 1, 2].map((step) => afterKey('ArrowRight', step))).toEqual([1, 2, null]);
  expect([0, 1, 2].map((step) => afterKey('ArrowLeft', step))).toEqual([null, 0, 1]);
});

it('goes forward with Enter and opens the app from the last screen', () => {
  expect([0, 1, LAST].map((step) => afterKey('Enter', step))).toEqual([1, 2, 'done']);
});

it('skips from every screen with Escape and ignores other keys', () => {
  expect([0, 1, 2].map((step) => afterKey('Escape', step))).toEqual(['done', 'done', 'done']);
  expect(afterKey(' ', 1)).toBeNull();
});

it('turns the arrows around where one reads from right to left', () => {
  expect([0, 1, 2].map((step) => afterKey('ArrowLeft', step, true))).toEqual([1, 2, null]);
  expect([0, 1, 2].map((step) => afterKey('ArrowRight', step, true))).toEqual([null, 0, 1]);
});
