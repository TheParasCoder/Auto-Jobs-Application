// Regression tests for the independent review of this package (finding 14): skill aliases that are
// also ordinary words matched in ordinary sentences.
import { describe, expect, it } from 'vitest';

import { findSkillIds } from './index';

describe('aliases that are ordinary words are read in context', () => {
  it.each<[string, string]>([
    ['windows of opportunity', 'windows'],
    ['Changes are made during maintenance windows only.', 'windows'],
    ['oracle of Delphi', 'oracle-db'],
    ['call routing and ticket routing', 'routing'],
    ['Used to heavy context switching', 'switching'],
    ['Dante Alighieri', 'dante'],
    ['puppet shows for children', 'config-management'],
    ['Swift response to incidents', 'swift'],
    ['The REST of the team is in Pune', 'rest-api'],
    ['Excel in a fast-paced team', 'excel'],
  ])('"%s" does not name %s', (text, skillId) => {
    expect(findSkillIds(text)).not.toContain(skillId);
  });

  it.each<[string, string]>([
    ['Windows, Linux and macOS', 'windows'],
    ['Windows 11 deployment', 'windows'],
    ['Support for Windows and Office', 'windows'],
    ['Oracle, MySQL and PostgreSQL', 'oracle-db'],
    ['Oracle Database administration', 'oracle-db'],
    ['Cisco routing and switching', 'routing'],
    ['Cisco routing and switching', 'switching'],
    ['Dante audio networking', 'dante'],
    ['Crestron, Dante, Biamp', 'dante'],
    ['Puppet and Ansible', 'config-management'],
    ['Swift and Kotlin', 'swift'],
    ['REST services', 'rest-api'],
    ['REST API design', 'rest-api'],
    ['Excel, Word and Outlook', 'excel'],
    ['Advanced Excel', 'excel'],
  ])('"%s" still names %s', (text, skillId) => {
    expect(findSkillIds(text)).toContain(skillId);
  });
});
