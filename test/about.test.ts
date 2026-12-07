import { expect, it } from 'vitest';
import { createAbout } from '../src/app/about';

it('toggles about on ? without repeating and removes the listener', () => {
  const target = new EventTarget();
  const panel = { hidden: true };
  const about = createAbout(target, panel);
  const key = (value: string, repeat = false) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperties(event, { key: { value }, repeat: { value: repeat } });
    target.dispatchEvent(event);
    return event;
  };
  expect(key('?').defaultPrevented).toBe(true);
  expect(panel.hidden).toBe(false);
  key('?', true);
  key('a');
  expect(panel.hidden).toBe(false);
  key('?');
  expect(panel.hidden).toBe(true);
  about.dispose();
  key('?');
  expect(panel.hidden).toBe(true);
});