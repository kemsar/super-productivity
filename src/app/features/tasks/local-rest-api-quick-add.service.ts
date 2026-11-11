import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { TagService } from '../tag/tag.service';
import { selectEnabledIssueProviders } from '../issue/store/issue-provider.selectors';
import { parseQuickAddText } from '../../../../electron/shared-with-frontend/quick-add-parser';
import { Task } from './task.model';
import { TODAY_TAG } from '../tag/tag.const';

const stripQuickAddLabelTokens = (rawTitle: string, labels: string[]): string => {
  if (!labels.length) return rawTitle;
  const tokens = new Set(labels.map((l) => '#' + l));
  return rawTitle
    .split(/\s+/)
    .filter((word) => !tokens.has(word))
    .join(' ')
    .trim();
};

/** Preserve the fork's quick-add grammar without duplicating GitLab label creation. */
@Injectable({ providedIn: 'root' })
export class LocalRestApiQuickAddService {
  private readonly _store = inject(Store);
  private readonly _tagService = inject(TagService);
  async resolve(
    title: string,
    additionalFields: Partial<Task>,
    isIgnoreShortSyntax: boolean,
  ): Promise<{ title: string; fields: Partial<Task> }> {
    const parsed = parseQuickAddText(title);
    const projectId =
      typeof additionalFields.projectId === 'string'
        ? additionalFields.projectId
        : undefined;
    let finalTitle = title;
    let fields: Partial<Task> = additionalFields;
    // `#label` → SP tags, but ONLY when no GitLab auto-create provider owns
    // the project. When one does, the GitLab path turns `#label` into a
    // GitLab label (which syncs back to a tag), so we must leave the raw
    // title for its effect to re-parse. Build a NEW fields object — Task's
    // tagIds is readonly.
    if (
      !isIgnoreShortSyntax &&
      parsed.labels.length &&
      !(await this._isGitlabAutoCreateProject(projectId))
    ) {
      const tagIds = this._resolveLabelsToTagIds(
        parsed.labels,
        Array.isArray(additionalFields.tagIds) ? [...additionalFields.tagIds] : [],
      );
      fields = { ...additionalFields, tagIds };
      finalTitle = stripQuickAddLabelTokens(title, parsed.labels) || title;
    }
    return { title: finalTitle, fields };
  }
  private async _isGitlabAutoCreateProject(
    projectId: string | undefined,
  ): Promise<boolean> {
    if (!projectId) return false;
    const providers = await firstValueFrom(
      this._store.select(selectEnabledIssueProviders),
    );
    return providers.some((p) => {
      if (p.issueProviderKey !== 'GITLAB') return false;
      const g = p as unknown as {
        token?: string | null;
        isAutoCreateIssues?: boolean;
        defaultProjectId?: string | null;
        treeImportMapping?: Record<string, { spProjectId: string }>;
      };
      if (!g.token || !g.isAutoCreateIssues) return false;
      if (g.defaultProjectId === projectId) return true;
      return g.treeImportMapping
        ? Object.values(g.treeImportMapping).some((e) => e.spProjectId === projectId)
        : false;
    });
  }

  /**
   * Resolves `#label` tokens to SP tag ids for the overlay's non-GitLab
   * fallback: reuses an existing tag (case-insensitive, never the virtual
   * TODAY_TAG) or creates one, merged into any pre-existing tagIds (deduped,
   * order preserved).
   */

  private _resolveLabelsToTagIds(labels: string[], existingTagIds: string[]): string[] {
    const existing = this._tagService.tags();
    const ids = [...existingTagIds];
    for (const label of labels) {
      const trimmed = label.trim();
      if (!trimmed) continue;
      const match = existing.find(
        (t) => t.title.toLowerCase() === trimmed.toLowerCase() && t.id !== TODAY_TAG.id,
      );
      const id = match ? match.id : this._tagService.addTag({ title: trimmed });
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
}
