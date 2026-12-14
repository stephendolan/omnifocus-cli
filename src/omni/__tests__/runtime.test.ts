import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as runtime from '../runtime.js';
import * as universe from '../universe.js';

const read = (file: string) => readFileSync(join(import.meta.dir, '..', file), 'utf8');
const source = read('runtime.ts');
const universeSource = read('universe.ts');
const globalsSource = read('globals.ts');

/** Source text without comments, for checks on what the code itself names. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

function declaredFunctions(text: string): string[] {
  return [...text.matchAll(/^export function (\w+)/gm)].map((match) => match[1]);
}

/** The text of one exported function, from its signature to its closing brace. */
function functionText(text: string, name: string): { start: number; end: number } {
  const start = text.indexOf(`export function ${name}(`);
  const end = text.indexOf('\n}\n', start);
  if (start === -1 || end === -1) throw new Error(`No function ${name}`);
  return { start, end };
}

// The bridge ships the runtime to OmniFocus as function source text. Anything
// a function reaches outside its own body must therefore be another exported
// function in the same file; these checks keep module-level state and
// unexported helpers, which would exist in Node but not in OmniFocus, out of it.
describe('Omni Automation runtime source', () => {
  it('has no imports', () => {
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\(/);
  });

  it('declares only exported functions and types at the top level', () => {
    const allowed = /^(export function |export type |export interface |\}|\)|\/\/|\/\*\*)/;
    const offending = source.split('\n').filter((line) => /^\S/.test(line) && !allowed.test(line));
    expect(offending).toEqual([]);
  });

  it('exports nothing but functions', () => {
    const others = Object.entries(runtime)
      .filter(([, member]) => typeof member !== 'function')
      .map(([name]) => name);
    expect(others).toEqual([]);
  });

  it('exports every function the source declares', () => {
    const declared = declaredFunctions(source);
    expect(declared.length).toBeGreaterThan(50);
    expect(Object.keys(runtime).sort()).toEqual(declared.sort());
  });
});

// universe.ts ships the same way, and may also call functions from runtime.ts.
describe('Universe source', () => {
  it('imports only from runtime.ts', () => {
    const imports = universeSource.split('\n').filter((line) => /^\s*import\s/.test(line));
    expect(imports.length).toBeGreaterThan(0);
    for (const line of imports) expect(line).toEndWith("from './runtime.js';");
    expect(universeSource).not.toMatch(/\brequire\(/);
  });

  it('declares only exported functions and the database collections at the top level', () => {
    const allowed = /^(import |declare const |export function |\}|\)|\/\/|\/\*\*| \*)/;
    const offending = universeSource
      .split('\n')
      .filter((line) => /^\S/.test(line) && !allowed.test(line));
    expect(offending).toEqual([]);
  });

  it('exports nothing but functions, and every function it declares', () => {
    const others = Object.entries(universe)
      .filter(([, member]) => typeof member !== 'function')
      .map(([name]) => name);
    expect(others).toEqual([]);
    expect(Object.keys(universe).sort()).toEqual(declaredFunctions(universeSource).sort());
  });

  it('shares no function name with runtime.ts, since both are declared in one script', () => {
    const runtimeNames = new Set(declaredFunctions(source));
    expect(declaredFunctions(universeSource).filter((name) => runtimeNames.has(name))).toEqual([]);
  });
});

// The compiler rejects a collection read outside universe.ts only while these
// declarations stay where they are. Each is one line of a fixed form.
describe('What the runtime can reach', () => {
  const collections = [
    'flattenedTasks',
    'flattenedProjects',
    'flattenedFolders',
    'flattenedTags',
    'folders',
    'tags',
    'inbox',
    'library',
    'document',
  ];

  it('declares as globals only the four functions that act on objects a caller holds', () => {
    const declared = [...globalsSource.matchAll(/^\s*(?:declare\s+)?const (\w+)\b/gm)];
    expect(declared.map((match) => match[1])).toEqual([
      'moveTasks',
      'moveSections',
      'moveTags',
      'deleteObject',
    ]);
  });

  it('declares the database collections in universe.ts and nowhere else', () => {
    const declared = [...universeSource.matchAll(/^declare const (\w+)\b/gm)];
    expect(declared.map((match) => match[1]).sort()).toEqual([...collections].sort());
    for (const file of ['globals.ts', 'runtime.ts', 'type-assertions.ts']) {
      const text = code(read(file));
      for (const name of collections) {
        expect(text).not.toMatch(new RegExp(`\\b(?:const|let|var|function) ${name}\\b`));
      }
    }
  });

  // A static lookup such as Folder.byIdentifier reaches any object in the
  // database, so a new one is a new way past the universe and is reviewed as one.
  it('confines direct task lookups to the whole database', () => {
    const universe = code(universeSource);
    const whole = functionText(universe, 'wholeUniverse');
    const direct = [...universe.matchAll(/[\w.]*byIdentifier\b/g)];
    expect(direct.map((match) => match[0])).toEqual(['Task.byIdentifier']);
    expect(direct[0].index).toBeGreaterThan(whole.start);
    expect(direct[0].index).toBeLessThan(whole.end);
    for (const text of [code(source), universe.replace('Task.byIdentifier', '')]) {
      for (const match of text.matchAll(/\b(?:Task|Project|Folder|Tag)\.(\w+)/g)) {
        expect(['ChildInsertionLocation', 'Status']).toContain(match[1]);
      }
    }
    const lookups = [...code(source).matchAll(/[\w.]*byIdentifier\b/g)].map((match) => match[0]);
    expect(new Set(lookups)).toEqual(new Set(['Perspective.Custom.byIdentifier']));
  });

  it('opens the Inbox to a new task without a destination, in createTask alone', () => {
    const body = functionText(source, 'createTask');
    const uses = [...source.matchAll(/\.capture(?:Ending|Note|Exists)\(/g)];
    expect(uses.length).toBe(3);
    for (const use of uses) {
      expect(use.index).toBeGreaterThan(body.start);
      expect(use.index).toBeLessThan(body.end);
    }
  });
});
