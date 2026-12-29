import React from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { FOCUS_RING, PRESS_FEEDBACK, cn } from '../utils/ui';

interface MarkdownRendererProps {
  content: string;
  onCitationClick?: (index: number) => void;
  className?: string;
}

const SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'span',
    'div',
    'math',
    'semantics',
    'mrow',
    'mi',
    'mo',
    'mn',
    'msup',
    'msub',
    'mfrac',
    'annotation',
  ],
  attributes: {
    ...defaultSchema.attributes,
    th: [...(defaultSchema.attributes?.th ?? []), 'rowSpan', 'colSpan', 'rowspan', 'colspan', 'align'],
    td: [...(defaultSchema.attributes?.td ?? []), 'rowSpan', 'colSpan', 'rowspan', 'colspan', 'align'],
    span: [...(defaultSchema.attributes?.span ?? []), 'className', 'style'],
    div: [...(defaultSchema.attributes?.div ?? []), 'className'],
    a: [...(defaultSchema.attributes?.a ?? []), 'href', 'data-citation'],
  },
};

function injectCitationLinks(markdown: string, enabled: boolean): string {
  if (!enabled) return markdown;
  return markdown.replace(/\[(\d+)\](?!\()/g, '[$1](#cite-$1)');
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  onCitationClick,
  className = '',
}) => {
  const processed = injectCitationLinks(content, Boolean(onCitationClick));

  return (
    <div className={className ? `rag-markdown ${className}` : 'rag-markdown'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, SANITIZE_SCHEMA],
          rehypeKatex,
        ]}
        components={{
          a: ({ href, children, ...props }) => {
            if (href && href.startsWith('#cite-') && onCitationClick) {
              const index = Number(href.replace('#cite-', ''));
              return (
                <button
                  type="button"
                  onClick={() => onCitationClick(index)}
                  className={cn(
                    'inline-flex items-center px-1.5 py-0.5 mx-0.5 text-xs font-semibold rounded-full bg-blue-600 text-white hover:bg-blue-500 align-baseline cursor-pointer tabular-nums',
                    PRESS_FEEDBACK,
                    FOCUS_RING
                  )}
                >
                  [{children}]
                </button>
              );
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="text-blue-400 underline hover:text-blue-300"
                {...props}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {processed}
      </ReactMarkdown>
    </div>
  );
};
