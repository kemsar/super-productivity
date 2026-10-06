import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MarkdownComponent } from 'ngx-markdown';
import { CodexMermaidFlowchartComponent } from './codex-mermaid-flowchart.component';

export interface CodexContentSegment {
  type: 'markdown' | 'mermaid';
  content: string;
}

export const splitCodexContent = (content: string): CodexContentSegment[] => {
  const segments: CodexContentSegment[] = [];
  const pattern = /```mermaid\s*\r?\n([\s\S]*?)```/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'markdown', content: content.slice(lastIndex, match.index) });
    }
    segments.push({ type: 'mermaid', content: match[1].trim() });
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < content.length) {
    segments.push({ type: 'markdown', content: content.slice(lastIndex) });
  }
  return segments.length ? segments : [{ type: 'markdown', content }];
};

@Component({
  selector: 'codex-message-content',
  templateUrl: './codex-message-content.component.html',
  styleUrl: './codex-message-content.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownComponent, CodexMermaidFlowchartComponent],
})
export class CodexMessageContentComponent {
  readonly content = input.required<string>();
  readonly segments = computed(() => splitCodexContent(this.content()));
}
