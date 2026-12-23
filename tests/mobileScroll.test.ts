import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { computeMoveListScrollTop, MoveList } from '../src/components/MoveList';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Mobile Auto-Scroll Regression Tests', () => {
  it('never uses scrollIntoView, window.scrollTo, window.scrollBy, or autoFocus anywhere in src/', () => {
    const files = collectSourceFiles(path.resolve(process.cwd(), 'src'));
    const forbidden = /\bscrollIntoView\s*\(|\bwindow\.scrollTo\s*\(|\bwindow\.scrollBy\s*\(|\bautoFocus\b/;
    const hits: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (forbidden.test(line)) {
          // Ignore comments describing what we removed
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          hits.push(`${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(hits, `Unexpected viewport auto-scroll triggers found:\n${hits.join('\n')}`).toEqual([]);
  });

  it('keeps Chessboard unkeyed (no remounting) in PlayPage and keeps MoveList scroll isolated', () => {
    const playPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/PlayPage.tsx'),
      'utf8'
    );
    const boardTagMatch = playPageSrc.match(/<Chessboard[\s\S]*?\/>/);
    expect(boardTagMatch).not.toBeNull();
    expect(boardTagMatch![0]).not.toMatch(/\bkey=/);

    const html = renderToStaticMarkup(
      React.createElement(MoveList, {
        moves: [
          { ply: 1, san: 'e4' },
          { ply: 2, san: 'd5' },
          { ply: 3, san: 'exd5' },
          { ply: 4, san: 'Qxd5' },
        ],
        currentPly: 4,
        onSelectPly: () => {},
      })
    );
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('overscroll-contain');
    expect(html).toContain('Qxd5');
  });

  it('returns null when MoveList container does not overflow or active move is already visible', () => {
    expect(
      computeMoveListScrollTop({
        containerTop: 500,
        containerBottom: 700,
        containerScrollTop: 0,
        containerScrollHeight: 160,
        containerClientHeight: 200,
        itemTop: 540,
        itemBottom: 564,
      })
    ).toBeNull();

    expect(
      computeMoveListScrollTop({
        containerTop: 500,
        containerBottom: 700,
        containerScrollTop: 40,
        containerScrollHeight: 400,
        containerClientHeight: 200,
        itemTop: 550,
        itemBottom: 574,
      })
    ).toBeNull();
  });

  it('scrolls only the MoveList container scrollTop downward when new move/capture falls below view', () => {
    const next = computeMoveListScrollTop({
      containerTop: 500,
      containerBottom: 700,
      containerScrollTop: 0,
      containerScrollHeight: 420,
      containerClientHeight: 200,
      itemTop: 710,
      itemBottom: 734,
      paddingPx: 6,
    });
    expect(next).toBe(40);
  });

  it('scrolls only the MoveList container scrollTop upward when stepping back above view', () => {
    const next = computeMoveListScrollTop({
      containerTop: 500,
      containerBottom: 700,
      containerScrollTop: 120,
      containerScrollHeight: 420,
      containerClientHeight: 200,
      itemTop: 470,
      itemBottom: 494,
      paddingPx: 6,
    });
    expect(next).toBe(84);
  });

  it('clamps MoveList scrollTop strictly within [0, scrollHeight - clientHeight]', () => {
    expect(
      computeMoveListScrollTop({
        containerTop: 500,
        containerBottom: 700,
        containerScrollTop: 200,
        containerScrollHeight: 400,
        containerClientHeight: 200,
        itemTop: 800,
        itemBottom: 824,
        paddingPx: 6,
      })
    ).toBe(200);

    expect(
      computeMoveListScrollTop({
        containerTop: 500,
        containerBottom: 700,
        containerScrollTop: 10,
        containerScrollHeight: 400,
        containerClientHeight: 200,
        itemTop: 420,
        itemBottom: 444,
        paddingPx: 6,
      })
    ).toBe(0);
  });

  it('preserves full page scrolling (no overflow-hidden lock on html/body/App root)', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).not.toMatch(/body\s*\{[^}]*overflow\s*:\s*hidden/i);
    expect(css).not.toMatch(/html\s*\{[^}]*overflow\s*:\s*hidden/i);

    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).not.toMatch(/min-h-screen[^>]*overflow-hidden/);
  });
});
