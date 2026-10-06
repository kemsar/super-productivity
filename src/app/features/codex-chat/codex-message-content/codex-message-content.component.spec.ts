import { parseMermaidFlowchart } from './codex-mermaid-flowchart.component';
import { splitCodexContent } from './codex-message-content.component';

describe('Codex message content', () => {
  it('separates Mermaid fences from surrounding Markdown', () => {
    expect(
      splitCodexContent(
        '# Plan\n\n```mermaid\nflowchart LR\nA[Build] --> B[Ship]\n```\n\nDone.',
      ),
    ).toEqual([
      { type: 'markdown', content: '# Plan\n\n' },
      { type: 'mermaid', content: 'flowchart LR\nA[Build] --> B[Ship]' },
      { type: 'markdown', content: '\n\nDone.' },
    ]);
  });

  it('parses the supported safe flowchart subset', () => {
    const diagram = parseMermaidFlowchart(
      'flowchart TD\nA[Prioritize] -->|then| B(Implement)\nB -.-> C{Release?}',
    );

    expect(diagram?.direction).toBe('TD');
    expect(diagram?.nodes.map(({ label }) => label)).toEqual([
      'Prioritize',
      'Implement',
      'Release?',
    ]);
    expect(diagram?.edges[0].label).toBe('then');
    expect(diagram?.edges[1].dashed).toBeTrue();
  });

  it('falls back for unsupported Mermaid syntax', () => {
    expect(parseMermaidFlowchart('sequenceDiagram\nA->>B: Hello')).toBeNull();
  });
});
