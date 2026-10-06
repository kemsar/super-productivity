import { hideCodexChatPanel, toggleCodexChatPanel } from './layout.actions';
import { INITIAL_LAYOUT_STATE, layoutReducer } from './layout.reducer';

describe('layoutReducer Codex chat panel', () => {
  it('opens Codex chat and closes other side-panel content', () => {
    const state = {
      ...INITIAL_LAYOUT_STATE,
      isShowNotes: true,
    };

    const result = layoutReducer(state, toggleCodexChatPanel());

    expect(result.isShowCodexChatPanel).toBeTrue();
    expect(result.isShowNotes).toBeFalse();
  });

  it('supports legacy layout state without the optional field', () => {
    const legacyState = { ...INITIAL_LAYOUT_STATE };
    delete legacyState.isShowCodexChatPanel;

    const opened = layoutReducer(legacyState, toggleCodexChatPanel());
    const closed = layoutReducer(opened, hideCodexChatPanel());

    expect(opened.isShowCodexChatPanel).toBeTrue();
    expect(closed.isShowCodexChatPanel).toBeFalse();
  });
});
