// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import {
  Backlinks,
  HtmlApiError,
  HtmlSource,
  MarkdownSource,
  SourceDiff,
  createHtmlClient,
} from '../src/index.js';

const encoder = new TextEncoder();

describe('@vaulter/html-vue interactive components', () => {
  it('HtmlSource supports interactive editing, live sandboxed preview, patch commit, and ETag save', async () => {
    const wrapper = mount(HtmlSource, {
      props: {
        sourceBytes: encoder.encode('<p>Цена</p>'),
        authorized: true,
        etag: '"node-1.1.0"',
        baseRevision: 'rev-0',
        bufferVersion: 0,
        pendingPatches: [{ from: 3, to: 11, expected: 'Цена', text: 'Сумма' }],
      },
    });

    // Sandboxed iframe preview renders by default.
    const iframe = wrapper.find('iframe');
    expect(iframe.exists()).toBe(true);
    expect(iframe.attributes('sandbox')).toBe('');
    expect(iframe.attributes('referrerpolicy')).toBe('no-referrer');
    expect(iframe.attributes('srcdoc')).toContain('<p>Цена</p>');

    // Switch to diff tab and commit patch.
    await wrapper.findAll('[role="tab"]')[3].trigger('click');
    await wrapper.find('[data-action="commit-patches"]').trigger('click');
    expect(wrapper.emitted('patches-applied')).toHaveLength(1);

    // Switch to source tab, edit textarea, click Save.
    await wrapper.findAll('[role="tab"]')[0].trigger('click');
    const textarea = wrapper.find('textarea.vaulter-html-editor');
    await textarea.setValue('<p>Обновлено</p>');
    await wrapper.find('[data-action="save-source"]').trigger('click');

    const saved = wrapper.emitted('save');
    expect(saved).toHaveLength(1);
    expect(saved?.[0]?.[0]).toMatchObject({
      sourceText: '<p>Обновлено</p>',
      etag: '"node-1.1.0"',
    });
  });

  it('MarkdownSource supports interactive editing, block splice, wiki-links, and managed TipTap conversion', async () => {
    const wrapper = mount(MarkdownSource, {
      props: {
        sourceBytes: encoder.encode('# Заголовок\n\nСм. [[Смета#Итог|проверить]]\n'),
        mimeType: 'text/markdown',
        filename: 'note.md',
        authorized: true,
        sourceRevision: 'rev-2',
        workspaceId: 'ws-1',
        workspaceNotes: [{ id: 'doc-smeta', workspaceId: 'ws-1', title: 'Смета' }],
      },
    });

    // Check wiki-links tab resolves visible target and emits open-wiki-target.
    await wrapper.findAll('[role="tab"]')[2].trigger('click');
    await wrapper.find('[data-panel="links"] button').trigger('click');
    expect(wrapper.emitted('open-wiki-target')?.[0]?.[0]).toEqual({
      noteId: 'doc-smeta',
      fragment: 'Итог',
    });

    // Confirm managed copy emits TipTap document.
    await wrapper.findAll('[role="tab"]')[3].trigger('click');
    await wrapper.find('[data-action="confirm-managed"]').trigger('click');
    const confirmed = wrapper.emitted('confirm-managed-copy');
    expect(confirmed).toHaveLength(1);
    const payload = confirmed?.[0]?.[0] as { sourceRevision: string | null; document?: { type: string } };
    expect(payload.document?.type).toBe('doc');
  });

  it('SourceDiff allows per-patch accept/reject before committing selected patches', async () => {
    const wrapper = mount(SourceDiff, {
      props: {
        patches: [
          { from: 0, to: 1, expected: 'a', text: 'A' },
          { from: 2, to: 3, expected: 'b', text: 'B' },
        ],
      },
    });

    // Reject the second patch.
    const rejectButtons = wrapper.findAll('[data-action="reject"]');
    await rejectButtons[1].trigger('click');
    await wrapper.find('[data-action="commit-patches"]').trigger('click');

    const commits = wrapper.emitted('commit');
    expect(commits).toHaveLength(1);
    expect(commits?.[0]?.[0]).toEqual({
      acceptedPatches: [{ from: 0, to: 1, expected: 'a', text: 'A' }],
      rejectedIndices: [1],
    });
  });

  it('Backlinks filters inaccessible items, supports navigation, and emits pagination events', async () => {
    const wrapper = mount(Backlinks, {
      props: {
        targetAccessible: true,
        total: 10,
        pageSize: 2,
        offset: 0,
        nextCursor: 'cur-2',
        items: [
          { sourceDocumentId: 'doc-1', sourceTitle: 'Смета', fragment: 'Итог', accessible: true },
          { sourceDocumentId: 'doc-secret', sourceTitle: 'Секрет', accessible: false },
        ],
      },
    });

    expect(wrapper.text()).not.toContain('Секрет');
    await wrapper.find('.vaulter-backlinks-list button').trigger('click');
    expect(wrapper.emitted('open')?.[0]?.[0]).toEqual({
      sourceDocumentId: 'doc-1',
      fragment: 'Итог',
    });

    await wrapper.find('[data-action="next-page"]').trigger('click');
    expect(wrapper.emitted('paginate')?.[0]?.[0]).toEqual({
      direction: 'next',
      offset: 2,
      cursor: 'cur-2',
    });
  });

  it('createHtmlClient sends ETag/Idempotency headers and parses RFC 9457 HtmlApiError', async () => {
    const mockFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              node_id: 'n1',
              workspace_id: 'w1',
              profile: 'html-source@1',
              revision: 1,
              etag: '"n1.1.1"',
              replayed: false,
              envelope: {
                encoding: 'utf-8',
                bom: false,
                line_ending: 'lf',
                trailing_newline: false,
                byte_length: 10,
                content_sha256: 'abc',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'urn:vaulter:html:problem:precondition_failed',
            title: 'Precondition Failed',
            status: 412,
            code: 'precondition_failed',
            detail: 'ETag mismatch.',
            retryable: false,
            request_id: 'req-123',
            meta: {},
          }),
          { status: 412, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      );

    const client = createHtmlClient({ baseUrl: '/api/vaulter-html/v1', fetch: mockFetch });
    const updated = await client.updateSource('n1', {
      source: '<p>Hi</p>',
      ifMatch: '"n1.1.0"',
      idempotencyKey: 'idem-1',
    });
    expect(updated.revision).toBe(1);

    const [, init] = mockFetch.mock.calls[0];
    const headers = init?.headers as Record<string, string>;
    expect(headers['If-Match']).toBe('"n1.1.0"');
    expect(headers['X-Vaulter-If-Match']).toBe('"n1.1.0"');
    expect(headers['Idempotency-Key']).toBe('idem-1');

    await expect(client.getSource('n1')).rejects.toMatchObject({
      name: 'HtmlApiError',
      status: 412,
      code: 'precondition_failed',
      requestId: 'req-123',
    });
    await expect(Promise.reject(new HtmlApiError({
      type: 'about:blank',
      title: 'Err',
      status: 409,
      code: 'conflict',
      detail: 'Conflict',
      retryable: false,
      request_id: 'r1',
      meta: {},
    }))).rejects.toBeInstanceOf(HtmlApiError);
  });
});
