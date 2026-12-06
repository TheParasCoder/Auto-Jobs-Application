import { describe, expect, it } from 'vitest';

import {
  customSkillId,
  findSkillIds,
  findSkills,
  getSkill,
  isKnownSkill,
  SKILL_CATEGORIES,
  skillIdForName,
  skillLabel,
  SKILLS,
} from './index';
import { tokenize } from './tokenize';

describe('SKILLS taxonomy', () => {
  it('is a curated list of roughly two hundred or more entries with unique kebab-case ids', () => {
    expect(SKILLS.length).toBeGreaterThanOrEqual(190);
    const ids = SKILLS.map((skill) => skill.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it('covers every category', () => {
    for (const category of SKILL_CATEGORIES) {
      expect(SKILLS.some((skill) => skill.category === category)).toBe(true);
    }
  });

  it('never maps one alias to two different skills', () => {
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const skill of SKILLS) {
      const labelIsExact = skill.caseSensitiveAliases.includes(skill.label);
      const names = [
        ...(labelIsExact ? [] : [`i:${skill.label.toLowerCase()}`]),
        ...skill.aliases.map((alias) => `i:${alias.toLowerCase()}`),
        ...skill.caseSensitiveAliases.map((alias) => `i:${alias.toLowerCase()}`),
      ];
      for (const name of names) {
        const key = tokenize(name.slice(2))
          .map((token) => token.norm)
          .join(' ');
        const previous = owner.get(key);
        if (previous !== undefined && previous !== skill.id)
          clashes.push(`${key}: ${previous} / ${skill.id}`);
        owner.set(key, skill.id);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('has no explicit alias that is a single letter', () => {
    for (const skill of SKILLS) {
      for (const alias of [...skill.aliases, ...skill.caseSensitiveAliases]) {
        expect(alias.replace(/[^\p{L}\p{N}]/gu, '').length, `${skill.id}: ${alias}`).toBeGreaterThan(1);
      }
    }
  });

  it('has the ids the specification names', () => {
    for (const id of [
      'fortinet',
      'cisco',
      'ccna',
      'active-directory',
      'microsoft-365',
      'windows-server',
      'linux',
      'tcp-ip',
      'dns',
      'dhcp',
      'vpn',
      'firewalls',
      'wifi',
      'itil',
      'crestron',
      'extron',
      'biamp',
      'q-sys',
      'dante',
      'zoom-rooms',
      'teams-rooms',
      'servicenow',
      'jira',
      'powershell',
      'python',
      'sql',
      'aws',
      'azure',
      'vmware',
    ]) {
      expect(isKnownSkill(id), id).toBe(true);
    }
  });
});

describe('findSkills', () => {
  it.each<[string, string[]]>([
    ['FortiGate and FortiOS upgrades', ['fortinet']],
    ['Office 365 / O365 / M365 administration', ['microsoft-365']],
    ['Experience with JavaScript', ['javascript']],
    ['Java, JavaScript', ['java', 'javascript']],
    ['C#, C++ and .NET', ['csharp', 'cpp', 'dotnet']],
    ['c# and c++11', ['csharp', 'cpp']],
    ['Q-SYS, QSYS, Q SYS', ['q-sys']],
    ['Wi-Fi, WiFi, wi fi', ['wifi']],
    ['TCP/IP, tcp-ip, TCP / IP', ['tcp-ip']],
    ['Node.js, NodeJS, node js', ['nodejs']],
    ['ASP.NET Core services', ['dotnet']],
    ['Microsoft Teams Rooms and Zoom Rooms', ['teams-rooms', 'zoom-rooms']],
    ['Microsoft Teams', ['teams']],
    ['Azure AD and Azure', ['entra-id', 'azure']],
    ['SQL Server and SQL', ['mssql', 'sql']],
    ['Windows Server 2019, Windows 11', ['windows-server', 'windows']],
    ['Cisco switching', ['cisco', 'switching']],
    ['Cisco routing and switching', ['cisco', 'routing', 'switching']],
    ['Cisco IOS', ['cisco']],
    ['CompTIA A+, Network+, Security+', ['comptia-a-plus', 'comptia-network-plus', 'comptia-security-plus']],
    ['Fortinet NSE 4', ['fortinet-nse']],
    ['CI/CD pipelines with GitHub Actions', ['ci-cd']],
    ['802.1X and RADIUS', ['nac', 'radius']],
    ['Active\nDirectory', ['active-directory']],
    ['Java+Spring Boot', ['java', 'spring']],
    ['POSTGRESQL', ['postgresql']],
    ['golang services', ['go']],
    ['R programming and RStudio', ['r-lang']],
    ['Embedded C firmware', ['c-lang', 'embedded']],
  ])('%j -> %j', (text, expected) => {
    expect(findSkillIds(text)).toEqual(expected);
  });

  it.each<[string, string]>([
    ['Team C delivered project R on time', 'single letters never match'],
    ['We go the extra mile', 'bare "go" is not Go'],
    ['Go above and beyond', 'not even capitalised'],
    ['javascripting scripts', 'no partial word match'],
    ['The example.net website', '.net inside a host name'],
    ['You excel in a fast-paced team and react quickly', 'lower-case verbs'],
    ['Assign IPs and user IDs', 'IPs / IDs are not IDS/IPS'],
    ['adds value in a san francisco office', 'lower-case look-alikes'],
    ['5+ years, grade A', 'plus sign after a number'],
    ['Active. Directory of contacts', 'sentence break between alias words'],
    ['', 'empty text'],
  ])('%j finds nothing (%s)', (text) => {
    expect(findSkillIds(text)).toEqual([]);
  });

  it('respects case-sensitive aliases', () => {
    expect(findSkillIds('Advanced user of Excel and Outlook')).toEqual(['excel', 'outlook']);
    expect(findSkillIds('REST services')).toEqual(['rest-api']);
    expect(findSkillIds('rest days')).toEqual([]);
    expect(findSkillIds('React and iOS apps')).toEqual(['react', 'ios']);
    expect(findSkillIds('AD, DNS, DHCP')).toEqual(['active-directory', 'dns', 'dhcp']);
  });

  it('reports the verbatim match, its position, a snippet and the number of occurrences', () => {
    const text = 'Summary\nSkills: Fortinet FortiGate, vpn, VPN tunnels';
    const matches = findSkills(text);
    expect(matches.map((m) => m.skillId)).toEqual(['fortinet', 'vpn']);
    const [fortinet, vpn] = matches;
    expect(fortinet).toMatchObject({ matched: 'Fortinet', label: 'Fortinet', occurrences: 2 });
    expect(text.slice(fortinet!.index, fortinet!.index + fortinet!.length)).toBe('Fortinet');
    expect(fortinet!.snippet).toBe('Skills: Fortinet FortiGate, vpn, VPN tunnels');
    expect(vpn).toMatchObject({ matched: 'vpn', occurrences: 2 });
  });

  it('finds every skill of the Asha Verma persona', () => {
    const text =
      'Fortinet FortiGate, Cisco switching, VPN, TCP/IP, DNS, DHCP, Active Directory, Microsoft 365, Windows Server, Wi-Fi, ITIL, Crestron, Zoom Rooms';
    expect(findSkillIds(text)).toEqual([
      'fortinet',
      'cisco',
      'switching',
      'vpn',
      'tcp-ip',
      'dns',
      'dhcp',
      'active-directory',
      'microsoft-365',
      'windows-server',
      'wifi',
      'itil',
      'crestron',
      'zoom-rooms',
    ]);
  });

  it('finds every label of the taxonomy through its own id (except bare one/two-letter labels)', () => {
    for (const skill of SKILLS) {
      if (/^\p{L}{1,2}$/u.test(skill.label)) continue;
      expect(findSkillIds(skill.label), skill.label).toContain(skill.id);
    }
  });

  it('stays fast on a long document', () => {
    const text = 'Network engineer with Cisco, Fortinet, AWS and Python. '.repeat(400);
    expect(findSkillIds(text)).toEqual(['cisco', 'fortinet', 'aws', 'python']);
  });
});

describe('skill lookups', () => {
  it('labels known, custom and unknown ids', () => {
    expect(skillLabel('microsoft-365')).toBe('Microsoft 365');
    expect(skillLabel('custom:fibre-splicing')).toBe('fibre splicing');
    expect(skillLabel('no-such-skill')).toBe('no such skill');
    expect(getSkill('q-sys')?.category).toBe('av');
    expect(getSkill('nope')).toBeUndefined();
  });

  it('knows which ids are canonical', () => {
    expect(isKnownSkill('fortinet')).toBe(true);
    expect(isKnownSkill('Fortinet')).toBe(false);
    expect(isKnownSkill('custom:fibre-splicing')).toBe(false);
  });

  it('builds custom ids', () => {
    expect(customSkillId('Fibre Splicing')).toBe('custom:fibre-splicing');
    expect(customSkillId('!!!')).toBeNull();
  });

  it.each<[string, string | null]>([
    ['FortiGate', 'fortinet'],
    ['  office 365 ', 'microsoft-365'],
    ['C++', 'cpp'],
    ['Cisco switching', null],
    ['Fortinet firewalls for banks', null],
    ['Underwater basket weaving', null],
  ])('skillIdForName(%j) -> %j', (name, expected) => {
    expect(skillIdForName(name)).toBe(expected);
  });
});
