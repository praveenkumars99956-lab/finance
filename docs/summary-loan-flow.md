# Summary loan flow

The summary is **not** an always-visible form section. It is a modal portal that
stays hidden until a user clicks a loan line or its **Edit** action in one of
these four lists:

- Daily (`daily`)
- Weekly (`weekly`)
- Monthly (`monthly`)
- Interest Loan / Instant Loan (`interest_only`)

There are no literal `LoanList`, `LoanItem`, `SummaryPopup`, or `EditModal`
components in this codebase. The equivalent pieces are the loan tables in the
four admin pages and the shared `LoanSummaryOverlay`.

## 1. State changes and UI flow

### Hidden state

`LoanSummaryOverlay` owns the visibility state:

```jsx
const [financeId, setFinanceId] = useState(null)
const triggerRef = useRef(null)

if (!financeId) return null
```

On mount, `financeId` is `null`, so no dialog is rendered. The former
"LOAN SUMMARY — ALWAYS VISIBLE" blocks were removed from the create/edit pages.

### Visible state

A document-level click listener reacts to clicks inside a supported row. It
opens for either the row's non-interactive area or the explicit Edit trigger,
but it ignores other row controls such as Delete.

```jsx
const LOAN_SUMMARY_TRIGGER_SELECTOR =
  '[data-loan-summary-trigger="true"]'

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, label, [contenteditable="true"]'

const ALLOWED_LOAN_LIST_VALUES = new Set([
  'daily',
  'weekly',
  'monthly',
  'interest_only'
])

function handleClick(event) {
  const row = event.target.closest('[data-finance-id]')
  if (!row) return

  const list = row.getAttribute('data-loan-list')
  if (!ALLOWED_LOAN_LIST_VALUES.has(list)) return

  const id = row.getAttribute('data-finance-id')
  if (!id) return

  const explicitTrigger = event.target.closest(
    LOAN_SUMMARY_TRIGGER_SELECTOR
  )

  if (
    !explicitTrigger &&
    event.target.closest(INTERACTIVE_SELECTOR)
  ) {
    return
  }

  event.preventDefault()
  triggerRef.current =
    explicitTrigger ||
    row.querySelector(LOAN_SUMMARY_TRIGGER_SELECTOR) ||
    null
  setFinanceId(id)
}
```

The flow is:

1. Page renders list rows; `financeId === null`; no dialog exists in the DOM.
2. User clicks the row (for example a customer or amount cell) or the row's
   **Edit** button.
3. The row's `data-finance-id` is captured, its `data-loan-list` is validated,
   and `financeId` becomes that id.
4. The portal renders above the app (`z-index: 2000`), loads the finance record,
   customer, category, and payments, then moves focus to the close button.
5. Close button, backdrop click, or `Escape` sets `financeId` back to `null` and
   restores focus to the row's Edit button.

Both the line click and the Edit action open the popup. Delete and other row
controls keep their own behavior.

## 2. Data and props expectations

A list item is the finance row returned from `finance_records`. The fields used
by the summary are:

```js
{
  id: 'fin-1',                       // required: popup lookup key
  finance_id: 'FIN-1',               // optional display label
  finance_type: 'daily',             // normalized for the type label
  customer_id: 'cust-1',             // optional customer lookup
  name: 'Ravi Kumar',                // fallback display name
  customer: {                        // optional joined customer
    full_name: 'Ravi Kumar',
    customer_id: 'C-1',
    phone: '',
    address: ''
  },
  collection_category_id: 'cat-1',   // optional category lookup
  principal_amount: 1000,
  interest_rate: 10,
  interest_accrual: 100,             // or interest_due
  amount: 1100,
  paid: 900,
  pending: 200,
  period: '10 Days',
  payment_date: '2026-01-01',
  entry_date: null,
  ending_date: '2026-01-10',
  next_due_date: '2026-01-05',
  loan_status: 'active'
}
```

The lists are organized as `filteredDailyLoans`, `filteredWeeklyLoans`,
`filteredMonthlyLoans`, and `filteredInterestOnlyLoans`, rendered as
`table.daily-list-table` or `table.loan-list-table`.

List membership is explicit in the DOM rather than inferred from a row id:

```jsx
<tr data-finance-id={loan.id} data-loan-list="daily">
<tr data-finance-id={loan.id} data-loan-list="weekly">
<tr data-finance-id={loan.id} data-loan-list="monthly">
<tr data-finance-id={loan.id} data-loan-list="interest_only">
```

The Edit button in each of those rows carries the trigger marker:

```jsx
<button
  type="button"
  data-loan-summary-trigger="true"
  onClick={() => editDailyLoan(loan)}
>
  {t('edit', 'Edit')}
</button>
```

`interest_only` is the existing Interest Loan / Instant Loan module.

## 3. Implementation details

Files changed:

| File | Change |
|---|---|
| `frontend/src/components/LoanSummaryOverlay.jsx` | Opens from supported row clicks or scoped Edit triggers; ignores other interactive row controls; restores focus to Edit. |
| `frontend/src/pages/admin/Daily.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/Weekly.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/Monthly.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/InterestOnly.jsx` | Removed always-visible summary; removed unused `summaryTotal`; tagged row and Edit button. |
| `frontend/src/components/LoanSummaryOverlay.test.jsx` | Covers hidden default, row-click opening, Edit opening, Delete rejection, focus, and unsupported lists. |
| `frontend/e2e/full-app.spec.js` | Covers live-row opening by line click and by keyboard-activated Edit. |
| `frontend/src/index.css` | Updated the overlay comment to describe both triggers. |
| `docs/summary-loan-flow.md` | This document. |

Hiding the summary by default is simply the initial `null` id plus the early
return:

```jsx
const [financeId, setFinanceId] = useState(null)

if (!financeId) return null
```

Opening at the top is handled by the existing portal:

```jsx
return createPortal(
  <div className="loan-summary-overlay">...</div>,
  document.body
)
```

The row/list allowlist prevents unrelated rows from opening the popup. The
interactive-element check prevents Delete, links, inputs, and other controls in
the row from opening it. The Edit button is explicitly allowed by
`data-loan-summary-trigger="true"`.

## 4. Edge cases and accessibility

- **Line click:** clicking a non-interactive cell inside a supported row opens
  the popup.
- **Keyboard activation:** the trigger is a native `<button type="button">`.
  Browsers synthesize a `click` from `Enter` and `Space`, so keyboard users can
  open the same dialog through **Edit**. The row itself is not made focusable.
- **Focus on open:** after the portal renders, focus moves to the close button.
  The dialog has `role="dialog"`, `aria-modal="true"`, and an
  `aria-labelledby` pointing at the visible title.
- **Focus on close:** `triggerRef` stores the clicked Edit button, or the row's
  Edit button when the line itself was clicked. Closing via the button,
  backdrop, or `Escape` restores focus to it.
- **Other row controls:** Delete and other interactive elements are ignored, so
  they keep their existing behavior.
- **Unknown or foreign rows:** rows outside the four supported lists cannot
  open the popup even if they expose a `data-finance-id`.
- **Body scroll:** `document.body.style.overflow = 'hidden'` while open and the
  previous value is restored on cleanup.
- **Concurrent loads:** if the id changes before the previous load completes,
  the old effect cancels its state updates.

## 5. Testing notes

### Manual verification

1. Load `/daily`, `/weekly`, `/monthly`, and `/interest-only`.
2. Confirm no "Loan Summary" section is visible on initial load or while
   creating a new loan.
3. Click a loan cell in each list. Confirm the full summary dialog appears with
   customer, loan facts, and payment history.
4. Click **Delete** in a row. Confirm the summary does not open.
5. Focus **Edit** and press `Enter`. Confirm the same dialog opens.
6. Press `Escape`, click the close button, and click the backdrop. Confirm the
   dialog closes, body scrolling resumes, and focus returns to Edit.
7. Confirm rows on other pages do not open the summary.

### Automated tests

`LoanSummaryOverlay.test.jsx` covers:

- initial hidden state;
- row-click opening with derived values and focus restoration;
- scoped Edit button opening;
- Delete and other non-trigger row buttons being ignored;
- buttons without the trigger marker being ignored;
- rows outside the four supported lists being ignored.

`full-app.spec.js` covers the live-row flow: a cell click opens the dialog,
`Escape` restores focus to Edit, then Edit opens it again.

Run:

```bash
cd frontend
npm run lint
npm test
npm run test:e2e
npm run build
```
