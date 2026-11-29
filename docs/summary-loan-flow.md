# Summary loan flow

The summary is **not** an always-visible form section. It is a modal portal that
stays hidden until a user opens the **Edit** action for a line in one of these
four lists:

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

A document-level click listener only reacts to an **explicit trigger button**
inside a supported row:

```jsx
const LOAN_SUMMARY_TRIGGER_SELECTOR =
  '[data-loan-summary-trigger="true"]'

const ALLOWED_LOAN_LIST_VALUES = new Set([
  'daily',
  'weekly',
  'monthly',
  'interest_only'
])

function handleClick(event) {
  const trigger = event.target.closest(
    LOAN_SUMMARY_TRIGGER_SELECTOR
  )
  if (!trigger) return

  const row = trigger.closest('[data-finance-id]')
  if (!row) return

  const list = row.getAttribute('data-loan-list')
  if (!ALLOWED_LOAN_LIST_VALUES.has(list)) return

  const id = row.getAttribute('data-finance-id')
  if (!id) return

  triggerRef.current = trigger
  setFinanceId(id)
}
```

The flow is:

1. Page renders list rows; `financeId === null`; no summary exists in the DOM.
2. User clicks or keyboard-activates the row's **Edit** button.
3. The row's `data-finance-id` is captured, its `data-loan-list` is validated,
   and `financeId` becomes that id.
4. The portal renders above the app (`z-index: 2000`), loads the finance record,
   customer, category, and payments, then moves focus to the close button.
5. Close button, backdrop click, or `Escape` sets `financeId` back to `null` and
   restores focus to the Edit button that opened it.

A plain click anywhere else in the row does **not** open the popup.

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

List membership is explicit in the DOM rather than inferred from a row click:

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
| `frontend/src/components/LoanSummaryOverlay.jsx` | Replaced generic `[data-finance-id]` row-click opening with scoped edit-trigger opening; added focus restoration. |
| `frontend/src/pages/admin/Daily.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/Weekly.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/Monthly.jsx` | Removed always-visible summary; tagged row and Edit button. |
| `frontend/src/pages/admin/InterestOnly.jsx` | Removed always-visible summary; removed unused `summaryTotal`; tagged row and Edit button. |
| `frontend/src/components/LoanSummaryOverlay.test.jsx` | Covers hidden default, row-click rejection, scoped edit opening, focus, and unsupported lists. |
| `frontend/e2e/full-app.spec.js` | Updated the live-loan summary test to open through keyboard-activated Edit. |
| `frontend/src/index.css` | Updated the overlay comment to describe the new trigger. |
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

The scoped conditions are the trigger selector plus the row list allowlist. A
button without `data-loan-summary-trigger="true"`, a row without
`data-finance-id`, or a row whose `data-loan-list` is outside the four allowed
values is ignored.

## 4. Edge cases and accessibility

- **Keyboard activation:** the trigger is a native `<button type="button">`.
  Browsers synthesize a `click` from `Enter` and `Space`, so the document click
  listener handles keyboard and pointer input with one code path. No separate
  `keydown` handler is needed for the trigger.
- **Focus on open:** after the portal renders, focus moves to the close button.
  The dialog has `role="dialog"`, `aria-modal="true"`, and an
  `aria-labelledby` pointing at the visible title.
- **Focus on close:** the originating Edit button is stored in `triggerRef`.
  Closing via the button, backdrop, or `Escape` restores focus to it.
- **Body scroll:** `document.body.style.overflow = 'hidden'` while open and the
  previous value is restored on cleanup.
- **Unknown or foreign rows:** rows outside the four supported lists cannot
  open the popup even if they expose a `data-finance-id`.
- **Concurrent loads:** if the id changes before the previous load completes,
  the old effect cancels its state updates.

## 5. Testing notes

### Manual verification

1. Load `/daily`, `/weekly`, `/monthly`, and `/interest-only`.
2. Confirm no "Loan Summary" section is visible on initial load or while
   creating a new loan.
3. Click a loan cell (not Edit) in each list. Confirm no dialog appears.
4. Click **Edit** in each list. Confirm the full summary dialog appears above
   the page with customer, loan facts, and payment history.
5. Press `Tab` from a focused Edit button and press `Enter`. Confirm the same
   dialog opens and focus moves to the close button.
6. Press `Escape`, click the close button, and click the backdrop. Confirm the
   dialog closes, body scrolling resumes, and focus returns to Edit.
7. Confirm Delete and other row controls do not open the summary.

### Automated tests

`LoanSummaryOverlay.test.jsx` covers:

- initial hidden state;
- generic loan-line clicks being ignored;
- scoped Edit button opening the summary with derived values;
- close-button focus on open and Edit-button focus restoration on `Escape`;
- buttons without the trigger marker being ignored;
- rows outside the four supported lists being ignored.

`full-app.spec.js` covers the live-row flow: a plain cell click does not open
the dialog, then keyboard-activated Edit does, and `Escape` restores focus.

Run:

```bash
cd frontend
npm run lint
npm test
npm run test:e2e
npm run build
```
