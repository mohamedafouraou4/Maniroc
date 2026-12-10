import { css } from 'lit';

// Page layout for the Carbon pages, on Carbon tokens (colours, spacing, type scale).
export const shared = css`
  :host {
    display: block;
    box-sizing: border-box;
    font-family: 'IBM Plex Sans', system-ui, sans-serif;
    color: var(--cds-text-primary);
  }
  *,
  *::before,
  *::after {
    box-sizing: inherit;
  }
  h1,
  h2,
  h3 {
    margin: 0;
    color: var(--cds-text-primary);
  }
  h1 {
    font-size: var(--cds-heading-05-font-size, 2rem);
    font-weight: var(--cds-heading-05-font-weight, 400);
    line-height: var(--cds-heading-05-line-height, 1.25);
  }
  h2 {
    font-size: var(--cds-heading-03-font-size, 1.25rem);
    font-weight: var(--cds-heading-03-font-weight, 400);
    line-height: var(--cds-heading-03-line-height, 1.4);
  }
  h3 {
    font-size: var(--cds-heading-02-font-size, 1rem);
    font-weight: var(--cds-heading-02-font-weight, 600);
    line-height: var(--cds-heading-02-line-height, 1.5);
  }
  p {
    margin: 0;
    font-size: var(--cds-body-01-font-size, 0.875rem);
    line-height: var(--cds-body-01-line-height, 1.43);
    letter-spacing: var(--cds-body-01-letter-spacing, 0.16px);
  }
  .page {
    max-width: 1200px;
    margin: 0 auto;
    padding: var(--cds-spacing-09, 3rem) var(--cds-spacing-07, 2rem);
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--cds-spacing-05, 1rem);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--cds-spacing-04, 0.75rem);
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
  .panel {
    background: var(--cds-layer-01);
    padding: var(--cds-spacing-06, 1.5rem);
  }
  .muted {
    color: var(--cds-text-secondary);
    font-size: var(--cds-label-01-font-size, 0.75rem);
    letter-spacing: var(--cds-label-01-letter-spacing, 0.32px);
  }
  .error {
    color: var(--cds-text-error);
    font-size: var(--cds-label-01-font-size, 0.75rem);
  }
  code,
  .mono {
    font-family: 'IBM Plex Mono', ui-monospace, monospace;
  }
`;
