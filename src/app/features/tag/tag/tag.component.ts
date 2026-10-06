import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  Signal,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { isSingleEmoji } from '../../../util/extract-first-emoji';

export interface TagComponentTag {
  title: string;
  icon?: string;
  svgIcon?: string;
  color?: string;
  theme?: {
    primary: string;
  };

  [key: string]: any;
}

@Component({
  selector: 'tag',
  templateUrl: './tag.component.html',
  styleUrls: ['./tag.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon],
  standalone: true,
  /* eslint-disable @typescript-eslint/naming-convention */
  host: {
    '[class.is-pill]': "appearance() === 'pill'",
    '[class.is-scoped-pill]': 'scopedLabel() !== null',
    '[style.--tag-color]': 'color()',
    '[style.--tag-contrast-color]': 'tagContrastColor()',
  },
  /* eslint-enable @typescript-eslint/naming-convention */
})
export class TagComponent {
  tag = input.required<TagComponentTag>();
  isHideTitle = input(false);
  appearance = input<'inline' | 'pill'>('pill');

  // @HostBinding('style.background')
  color: Signal<string | undefined> = computed(() => {
    const currentTag = this.tag();
    return currentTag.color || (currentTag.theme && currentTag.theme.primary);
  });

  scopedLabel = computed(() => {
    if (this.appearance() !== 'pill') {
      return null;
    }

    const currentTag = this.tag();
    if (currentTag.icon || currentTag.svgIcon) {
      return null;
    }

    const separatorIndex = currentTag.title.lastIndexOf('::');
    if (separatorIndex <= 0 || separatorIndex >= currentTag.title.length - 2) {
      return null;
    }

    return {
      scope: currentTag.title.slice(0, separatorIndex),
      value: currentTag.title.slice(separatorIndex + 2),
    };
  });

  tagContrastColor = computed(() => {
    const color = this.color()?.trim();
    if (!color) {
      return 'var(--text-color)';
    }

    const hexMatch = color.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
    if (!hexMatch) {
      return 'var(--text-color)';
    }

    const hex =
      hexMatch[1].length === 3
        ? [...hexMatch[1]].map((channel) => channel + channel).join('')
        : hexMatch[1];
    const channels = [0, 2, 4].map((offset) =>
      Number.parseInt(hex.slice(offset, offset + 2), 16),
    );
    const [red, green, blue] = channels.map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045
        ? normalized / 12.92
        : Math.pow((normalized + 0.055) / 1.055, 2.4);
    });
    const luminance = [0.2126 * red, 0.7152 * green, 0.0722 * blue].reduce(
      (sum, channel) => sum + channel,
      0,
    );
    const lightContrast = 1.05 / (luminance + 0.05);
    const darkContrast = (luminance + 0.05) / 0.05;

    return lightContrast >= darkContrast ? 'var(--c-light-90)' : 'var(--c-dark-90)';
  });

  isEmojiIcon: Signal<boolean> = computed(() => {
    const currentTag = this.tag();
    return currentTag.icon ? isSingleEmoji(currentTag.icon) : false;
  });
}
