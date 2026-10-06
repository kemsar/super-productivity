import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../../../t.const';
import { GitlabProjectDiscoveryCandidate } from '../gitlab-group-tree.model';

export interface GitlabProjectDiscoveryDialogData {
  group: string;
  candidates: ReadonlyArray<GitlabProjectDiscoveryCandidate>;
}

export interface GitlabProjectDiscoveryDialogResult {
  action: 'import' | 'ignore';
  projectPaths: string[];
}

@Component({
  selector: 'dialog-gitlab-project-discovery',
  templateUrl: './dialog-gitlab-project-discovery.component.html',
  styleUrls: ['./dialog-gitlab-project-discovery.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatCheckbox,
    TranslatePipe,
  ],
})
export class DialogGitlabProjectDiscoveryComponent {
  private readonly _dialogRef =
    inject<
      MatDialogRef<
        DialogGitlabProjectDiscoveryComponent,
        GitlabProjectDiscoveryDialogResult | undefined
      >
    >(MatDialogRef);

  readonly data = inject<GitlabProjectDiscoveryDialogData>(MAT_DIALOG_DATA);
  readonly T = T;
  readonly selectedPaths = new Set(
    this.data.candidates.map((candidate) => candidate.project.fullPath),
  );

  isSelected(path: string): boolean {
    return this.selectedPaths.has(path);
  }

  setSelected(path: string, isSelected: boolean): void {
    if (isSelected) {
      this.selectedPaths.add(path);
    } else {
      this.selectedPaths.delete(path);
    }
  }

  close(): void {
    this._dialogRef.close();
  }

  submit(action: GitlabProjectDiscoveryDialogResult['action']): void {
    const projectPaths = [...this.selectedPaths];
    if (projectPaths.length === 0) {
      return;
    }
    this._dialogRef.close({ action, projectPaths });
  }
}
