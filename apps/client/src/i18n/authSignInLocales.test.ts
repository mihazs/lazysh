import {expect, it} from 'vitest';
import {english} from './en';
import {brazilianPortuguese, spanish} from './translations';

// Strings that are format only, or the same word in the language.
const sameInSpanish = new Set(['authAuditRow', 'authAuditRowPage', 'authReview', 'authShimUseThisDevice']);
const sameInPortuguese = new Set(['authAuditRow', 'authAuditRowPage']);
const keys = (Object.keys(english) as (keyof typeof english)[]).filter(key => key.startsWith('auth'));

it('translates every sign-in and browser-request sentence into Portuguese and Spanish, with the same values to fill in', () => {
  expect(keys.length).toBeGreaterThan(80);
  const placeholders = (text: string) => [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1]).sort();
  for (const key of keys) {
    if (!sameInPortuguese.has(key)) expect(brazilianPortuguese[key], `pt-BR ${key}`).not.toBe(english[key]);
    if (!sameInSpanish.has(key)) expect(spanish[key], `es ${key}`).not.toBe(english[key]);
    for (const catalog of [brazilianPortuguese, spanish]) expect(placeholders(catalog[key]), key).toEqual(placeholders(english[key]));
  }
});

it('never writes the address of a page, a code or a state into a sentence: the sentences take hosts and ports only', () => {
  const allowed = new Set(['host', 'port', 'page', 'idp', 'command', 'launcher', 'printed', 'choice', 'count', 'decision', 'outcome', 'value1']);
  for (const key of keys) for (const [, name] of english[key].matchAll(/\{\{([^{}]+)\}\}/g)) expect(allowed.has(name), `${key} takes ${name}`).toBe(true);
});
