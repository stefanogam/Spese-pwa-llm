const STORAGE_KEY = "spese-pwa-locale-v66";
const APP_VERSION = "V.117";
const GOOGLE_CLIENT_ID = "307678452072-ggt9vfsaamel3i0lma1sb8vjug6p33so.apps.googleusercontent.com";
const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GOOGLE_DRIVE_BACKUP_FILE_NAME = "spese-pwa-backup.json";
const LOCAL_BACKUP_KEY = "spese-pwa-locale-last-json-backup";
const BACKUP_STATUS_KEY = "spese-pwa-locale-backup-status";

const defaultCategories = [
  "Alimentari",
  "Casa",
  "Trasporti",
  "Bollette",
  "Svago",
  "Salute",
  "Abbonamenti",
  "Altro"
];

const paymentMethods = ["Contanti", "Carta", "Bancomat", "Bonifico", "Voucher", "Altro"];
const expenseNeedTypes = ["Necessaria", "Utile", "Rimandabile", "Superflua"];
const recurrenceTypes = ["Una tantum", "Ricorrente", "Annuale", "Plurimensile", "Abbonamento"];
const savingPotentialLevels = ["No", "Parzialmente", "Sì"];
let paymentSplitRows = [];
let lastCompetenceDateValue = "";

const initialState = {
  selectedMonth: getCurrentMonth(),
  selectedExpensesMonth: getCurrentMonth(),
  selectedExpensesDateFrom: getMonthStartDate(getCurrentMonth()),
  selectedExpensesDateTo: getMonthEndDate(getCurrentMonth()),
  selectedExpenseCategories: [],
  selectedExpenseDescriptionSearch: "",
  selectedReportMonth: getCurrentMonth(),
  selectedMultiReportReferenceMonth: getCurrentMonth(),
  selectedMultiReportMonthsBefore: 0,
  selectedMultiReportMonthsAfter: 0,
  selectedMultiReportCategories: [],
  selectedMultiReportMetric: "net",
  multiReportExcludeVoucher: false,
  multiReportPercentageView: false,
  multiReportTableSort: "total",
  selectedFamilyBudgetReferenceMonth: getCurrentMonth(),
  selectedFamilyBudgetMonthsBefore: 0,
  selectedFamilyBudgetMonthsAfter: 12,
  lastBackupDate: "",
  lastIncomeReminderDismissedMonth: "",
  lastCategoryAutoOrderDate: "",
  migrations: {},
  smsBasket: [],
  incomes: [],
  categories: [...defaultCategories],
  categorySettings: {},
  expenses: [],
  reimbursements: [],
  thresholds: {
    totalLimit: 1400,
    categoryLimits: {
      Alimentari: 350,
      Casa: 250,
      Trasporti: 120,
      Bollette: 250,
      Svago: 150,
      Salute: 100,
      Abbonamenti: 80,
      Altro: 100
    }
  }
};

let deferredPrompt = null;
let editingExpenseId = null;
let editingReimbursementId = null;
let editingIncomeId = null;
let reimbursementSourceExpenseId = null;
let googleDriveTokenClient = null;
let googleDriveAccessToken = "";
let googleDriveTokenExpiresAt = 0;

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeCategoryName(value) {
  return String(value || "").trim().toLowerCase();
}

function getDefaultCategorySettings(category) {
  const defaultIndex = defaultCategories.findIndex(item => normalizeCategoryName(item) === normalizeCategoryName(category));
  const order = defaultIndex >= 0 ? (defaultIndex + 1) * 10 : 999;

  if (normalizeCategoryName(category) === "vacanze") {
    return {
      splitMode: "calendar-year",
      months: 12,
      order
    };
  }

  return {
    splitMode: "none",
    months: 2,
    order
  };
}

function normalizeCategorySettings(settings, category) {
  const fallback = getDefaultCategorySettings(category);
  const splitMode = ["none", "custom-months", "calendar-year"].includes(settings?.splitMode)
    ? settings.splitMode
    : fallback.splitMode;
  const months = Math.max(2, Math.min(12, Number(settings?.months || fallback.months || 2)));
  const order = Number(settings?.order ?? fallback.order);

  return {
    splitMode,
    months: splitMode === "calendar-year" ? 12 : months,
    order: Number.isFinite(order) ? order : fallback.order,
    targetLimit: Math.max(0, Number(settings?.targetLimit || 0)),
    reductionGoal: Math.max(0, Math.min(100, Number(settings?.reductionGoal || 0)))
  };
}

function normalizeChoice(value, allowedValues, fallback) {
  return allowedValues.includes(value) ? value : fallback;
}

function normalizeTags(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map(item => String(item || "").trim()).filter(Boolean))];
  }

  return [...new Set(String(value || "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean))];
}

function getTagsText(tags) {
  return normalizeTags(tags).join(", ");
}

function normalizeExpenseAnalytics(expense) {
  const recurrenceFallback = expense?.type === "multi" ? "Plurimensile" : "Una tantum";
  const recurrenceType = expense?.type === "multi"
    ? "Plurimensile"
    : normalizeChoice(expense?.recurrenceType, recurrenceTypes, recurrenceFallback);

  return {
    needType: normalizeChoice(expense?.needType || expense?.expenseType, expenseNeedTypes, "Utile"),
    recurrenceType,
    merchant: String(expense?.merchant || expense?.vendor || "").trim(),
    tags: normalizeTags(expense?.tags),
    savingPotential: normalizeChoice(expense?.savingPotential || expense?.isSaveable, savingPotentialLevels, "Parzialmente")
  };
}

function getCategorySettings(category) {
  if (!state.categorySettings) {
    state.categorySettings = {};
  }

  if (!state.categorySettings[category]) {
    state.categorySettings[category] = getDefaultCategorySettings(category);
  }

  state.categorySettings[category] = normalizeCategorySettings(state.categorySettings[category], category);
  return state.categorySettings[category];
}

function getOrderedCategories() {
  return [...state.categories].sort((a, b) => {
    const settingsA = getCategorySettings(a);
    const settingsB = getCategorySettings(b);
    return Number(settingsA.order || 999) - Number(settingsB.order || 999) || a.localeCompare(b, "it");
  });
}

function sortCategoriesByOrder() {
  state.categories = getOrderedCategories();
}

function getExpenseActivityDate(expense) {
  return expense?.activityAt
    || expense?.updatedAt
    || expense?.createdAt
    || expense?.insertedAt
    || expense?.date
    || new Date().toISOString();
}

function isDateStringAfter(dateString, cutoffDateString) {
  return Boolean(dateString && /^\d{4}-\d{2}-\d{2}$/.test(dateString) && dateString > cutoffDateString);
}

function getDateMonthsAgoString(monthsAgo) {
  const date = new Date();
  date.setMonth(date.getMonth() - monthsAgo);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function applyDailyCategoryAutoOrder() {
  const today = getTodayDateString();
  if (state.lastCategoryAutoOrderDate === today) return;

  const fromDate = getDateMonthsAgoString(2);
  const toDate = today;
  const counts = {};

  state.categories.forEach(category => {
    counts[category] = 0;
  });

  state.expenses.forEach(expense => {
    if (!state.categories.includes(expense.category)) return;
    const activityDate = String(getExpenseActivityDate(expense)).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(activityDate)) return;
    if (activityDate < fromDate || activityDate > toDate) return;
    counts[expense.category] = (counts[expense.category] || 0) + 1;
  });

  state.categories = [...state.categories].sort((a, b) => {
    const countDifference = Number(counts[b] || 0) - Number(counts[a] || 0);
    if (countDifference !== 0) return countDifference;
    return a.localeCompare(b, "it", { sensitivity: "base" });
  });

  state.categories.forEach((category, index) => {
    state.categorySettings[category] = normalizeCategorySettings({
      ...getCategorySettings(category),
      order: (index + 1) * 10
    }, category);
  });

  state.lastCategoryAutoOrderDate = today;
}

function restoreFutureExpensesMovedByV83(migrated) {
  const v83MigrationKey = "futureExpensesAfter2026-07-02To2026-06-30";
  const restoreMigrationKey = "restoreFutureExpensesMovedByV83";

  if (!migrated.migrations?.[v83MigrationKey] || migrated.migrations?.[restoreMigrationKey]) {
    return migrated;
  }

  migrated.expenses = migrated.expenses.map(expense => {
    const activityDate = String(expense.activityAt || "").slice(0, 10);
    const createdDate = String(expense.createdAt || "").slice(0, 10);
    const canRestoreOriginalDate = expense.date === "2026-06-30"
      && expense.month === "2026-06"
      && isDateStringAfter(activityDate, "2026-07-02")
      && activityDate === createdDate;

    if (!canRestoreOriginalDate) return expense;

    return {
      ...expense,
      date: activityDate,
      month: getMonthFromDate(activityDate)
    };
  });

  migrated.migrations = {
    ...(migrated.migrations || {}),
    [restoreMigrationKey]: new Date().toISOString()
  };

  return migrated;
}

// Elenco delle chiavi di storage usate dalle versioni precedenti (v65 -> v1),
// usato solo per la migrazione automatica di installazioni molto vecchie.
const LEGACY_STORAGE_KEYS = Array.from({ length: 65 }, (_, index) => `spese-pwa-locale-v${65 - index}`);

function findLegacySavedState() {
  for (const key of LEGACY_STORAGE_KEYS) {
    const value = localStorage.getItem(key);
    if (value) return value;
  }
  return null;
}

// Se il caricamento dei dati salvati fallisce (es. JSON corrotto), qui viene
// registrato cosa è successo, così l'avvio dell'app può avvisare l'utente
// invece di ripartire silenziosamente da un archivio vuoto.
let stateLoadIssue = null;

function loadState() {
  const saved = localStorage.getItem(STORAGE_KEY);

  if (!saved) {
    const oldSaved = findLegacySavedState();
    if (oldSaved) {
      try {
        const oldState = JSON.parse(oldSaved);
        return migrateState(oldState);
      } catch (error) {
        stateLoadIssue = { key: "legacy", raw: oldSaved, error };
        return structuredClone(initialState);
      }
    }

    return structuredClone(initialState);
  }

  try {
    return migrateState(JSON.parse(saved));
  } catch (error) {
    stateLoadIssue = { key: STORAGE_KEY, raw: saved, error };
    return structuredClone(initialState);
  }
}

function migrateState(rawState) {
  const migrated = {
    selectedMonth: rawState.selectedMonth || getCurrentMonth(),
    selectedExpensesMonth: rawState.selectedExpensesMonth || rawState.selectedMonth || getCurrentMonth(),
    selectedExpensesDateFrom: rawState.selectedExpensesDateFrom || getMonthStartDate(rawState.selectedExpensesMonth || rawState.selectedMonth || getCurrentMonth()),
    selectedExpensesDateTo: rawState.selectedExpensesDateTo || getMonthEndDate(rawState.selectedExpensesMonth || rawState.selectedMonth || getCurrentMonth()),
    selectedExpenseCategories: Array.isArray(rawState.selectedExpenseCategories) ? rawState.selectedExpenseCategories : [],
    selectedExpenseDescriptionSearch: rawState.selectedExpenseDescriptionSearch || "",
    selectedReportMonth: rawState.selectedReportMonth || rawState.selectedMonth || getCurrentMonth(),
    selectedMultiReportReferenceMonth: rawState.selectedMultiReportReferenceMonth || getCurrentMonth(),
    selectedMultiReportMonthsBefore: Number(rawState.selectedMultiReportMonthsBefore || 0),
    selectedMultiReportMonthsAfter: Number(rawState.selectedMultiReportMonthsAfter || 0),
    selectedMultiReportCategories: Array.isArray(rawState.selectedMultiReportCategories) ? rawState.selectedMultiReportCategories : [],
    selectedMultiReportMetric: rawState.selectedMultiReportMetric || "net",
    multiReportExcludeVoucher: Boolean(rawState.multiReportExcludeVoucher),
    multiReportPercentageView: Boolean(rawState.multiReportPercentageView),
    multiReportTableSort: rawState.multiReportTableSort || "total",
    selectedFamilyBudgetReferenceMonth: rawState.selectedFamilyBudgetReferenceMonth || getCurrentMonth(),
    selectedFamilyBudgetMonthsBefore: Number(rawState.selectedFamilyBudgetMonthsBefore ?? 0),
    selectedFamilyBudgetMonthsAfter: Number(rawState.selectedFamilyBudgetMonthsAfter ?? 12),
    lastBackupDate: rawState.lastBackupDate || "",
    lastIncomeReminderDismissedMonth: rawState.lastIncomeReminderDismissedMonth || "",
    lastCategoryAutoOrderDate: rawState.lastCategoryAutoOrderDate || "",
    migrations: rawState.migrations && typeof rawState.migrations === "object" ? rawState.migrations : {},
    incomes: Array.isArray(rawState.incomes) ? rawState.incomes : [],
    smsBasket: Array.isArray(rawState.smsBasket) ? rawState.smsBasket : [],
    categories: rawState.categories || [...defaultCategories],
    categorySettings: rawState.categorySettings && typeof rawState.categorySettings === "object" ? rawState.categorySettings : {},
    expenses: Array.isArray(rawState.expenses) ? rawState.expenses : [],
    reimbursements: Array.isArray(rawState.reimbursements) ? rawState.reimbursements : [],
    thresholds: rawState.thresholds || structuredClone(initialState.thresholds)
  };

  if (!migrated.thresholds.categoryLimits) {
    migrated.thresholds.categoryLimits = {};
  }

  migrated.categories.forEach((category, index) => {
    if (migrated.thresholds.categoryLimits[category] === undefined) {
      migrated.thresholds.categoryLimits[category] = 0;
    }

    if (!migrated.categorySettings[category]) {
      migrated.categorySettings[category] = getDefaultCategorySettings(category);
    } else {
      migrated.categorySettings[category] = normalizeCategorySettings(migrated.categorySettings[category], category);
    }

    if (migrated.categorySettings[category].order === undefined) {
      migrated.categorySettings[category].order = (index + 1) * 10;
    }
  });

  Object.keys(migrated.categorySettings).forEach(category => {
    if (!migrated.categories.includes(category)) {
      delete migrated.categorySettings[category];
    }
  });

  migrated.expenses = migrated.expenses.map(expense => {
    const amount = roundToTwoDecimals(Number(expense.amount || 0));
    const paymentBreakdown = Array.isArray(expense.paymentBreakdown) && expense.paymentBreakdown.length > 0
      ? normalizePaymentBreakdown(expense.paymentBreakdown, amount)
      : [{ method: expense.paymentMethod || "Bancomat", amount }];
    const analytics = normalizeExpenseAnalytics(expense);

    return {
      ...expense,
      amount,
      createdAt: expense.createdAt || expense.insertedAt || expense.date || new Date().toISOString(),
      activityAt: getExpenseActivityDate(expense),
      paidDate: expense.paidDate || expense.date,
      month: expense.month || getMonthFromDate(expense.date),
      type: expense.type || "single",
      paymentMethod: getPaymentMethodLabel(paymentBreakdown),
      paymentBreakdown,
      ...analytics
    };
  });

  migrated.reimbursements = migrated.reimbursements.map(reimbursement => ({
    id: reimbursement.id || createId(),
    amount: roundToTwoDecimals(Number(reimbursement.amount || 0)),
    category: reimbursement.category || "Altro",
    date: reimbursement.date || getTodayDateString(),
    month: reimbursement.month || getMonthFromDate(reimbursement.date || getTodayDateString()),
    description: reimbursement.description || ""
  })).filter(reimbursement => reimbursement.amount > 0);

  migrated.incomes = migrated.incomes.map(income => ({
    id: income.id || createId(),
    amount: roundToTwoDecimals(Number(income.amount || 0)),
    month: income.month || getCurrentMonth(),
    description: income.description || "Entrata"
  })).filter(income => income.amount > 0);

  migrated.thresholds.totalLimit = migrated.categories.reduce((sum, category) => {
    return sum + Number(migrated.thresholds.categoryLimits[category] || 0);
  }, 0);

  restoreFutureExpensesMovedByV83(migrated);

  migrated.categories = [...migrated.categories].sort((a, b) => {
    const settingsA = migrated.categorySettings[a] || getDefaultCategorySettings(a);
    const settingsB = migrated.categorySettings[b] || getDefaultCategorySettings(b);
    return Number(settingsA.order || 999) - Number(settingsB.order || 999) || a.localeCompare(b, "it");
  });

  return migrated;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error("Impossibile salvare i dati in locale.", error);
    appAlert(
      "Non sono riuscito a salvare i dati sul dispositivo (spazio esaurito o modalità privata/incognito). " +
      "Le ultime modifiche potrebbero non essere state salvate: esporta subito un backup JSON dalla sezione Soglie > Backup.",
      "Salvataggio non riuscito"
    );
  }
}

let state = loadState();
applyDailyCategoryAutoOrder();

if (stateLoadIssue) {
  // I dati salvati non erano leggibili: NON li sovrascriviamo subito.
  // Conserviamo il contenuto originale (illeggibile) in una chiave separata,
  // così resta un'ultima possibilità di recupero manuale, e avvisiamo l'utente.
  try {
    localStorage.setItem(`${STORAGE_KEY}-corrotto-${Date.now()}`, stateLoadIssue.raw);
  } catch (secondaryError) {
    console.error("Impossibile conservare la copia dei dati non leggibili.", secondaryError);
  }

  console.error("Dati salvati non leggibili, avvio con archivio vuoto.", stateLoadIssue.error);
  appAlert(
    "I dati salvati sul dispositivo non sono leggibili: l'app è ripartita con un archivio vuoto per poter funzionare. " +
    "Una copia (non leggibile) dei dati originali è stata conservata nel browser, per un eventuale recupero manuale. " +
    "Se hai un backup JSON o su Google Drive, usalo subito dalla sezione Soglie > Backup per ripristinare le tue spese.",
    "Dati non leggibili"
  );
} else {
  saveState();
}

function showAppModal({ title, message, contentHtml = "", actions }) {
  return new Promise(resolve => {
    const modal = document.getElementById("appModal");
    const titleElement = document.getElementById("appModalTitle");
    const messageElement = document.getElementById("appModalMessage");
    const actionsElement = document.getElementById("appModalActions");

    if (!modal || !titleElement || !messageElement || !actionsElement) {
      resolve(actions?.[0]?.value ?? true);
      return;
    }

    titleElement.textContent = title;
    if (contentHtml) {
      messageElement.innerHTML = contentHtml;
    } else {
      messageElement.textContent = message;
    }
    actionsElement.innerHTML = "";

    actions.forEach(action => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = action.label;
      if (action.className) button.className = action.className;
      button.addEventListener("click", () => {
        modal.classList.add("hidden");
        actionsElement.innerHTML = "";
        resolve(action.value);
      }, { once: true });
      actionsElement.appendChild(button);
    });

    modal.classList.remove("hidden");
  });
}

function appAlert(message, title = "Avviso") {
  return showAppModal({
    title,
    message,
    actions: [{ label: "OK", value: true }]
  });
}

function appConfirm(message, title = "Conferma") {
  return showAppModal({
    title,
    message,
    actions: [
      { label: "Conferma", value: true },
      { label: "Annulla", value: false, className: "secondary" }
    ]
  });
}

function renderMonthPickerButton(buttonId, month, fallbackText = "Seleziona mese") {
  const button = document.getElementById(buttonId);
  if (!button) return;
  button.textContent = month ? getMonthLabel(month) : fallbackText;
}

function getMonthPickerYears(selectedMonth = getCurrentMonth()) {
  const selectedYear = Number((selectedMonth || getCurrentMonth()).slice(0, 4));
  const years = new Set([selectedYear, new Date().getFullYear()]);
  state.expenses.forEach(expense => {
    if (expense.month) years.add(Number(expense.month.slice(0, 4)));
  });
  state.incomes.forEach(income => {
    if (income.month) years.add(Number(income.month.slice(0, 4)));
  });
  for (let offset = -2; offset <= 2; offset++) {
    years.add(selectedYear + offset);
  }
  return [...years].filter(Number.isFinite).sort((a, b) => b - a);
}

function showMonthPicker({ title = "Seleziona mese", selectedMonth = getCurrentMonth(), onSelect }) {
  const current = selectedMonth || getCurrentMonth();
  const selectedYear = Number(current.slice(0, 4));
  const selectedMonthNumber = Number(current.slice(5, 7));
  const monthNames = Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, "0");
    return {
      month,
      label: getMonthLabel(`${selectedYear}-${month}`).replace(` ${selectedYear}`, "")
    };
  });

  const contentHtml = `
    <div class="month-picker">
      <label>
        Anno
        <select id="monthPickerYear">
          ${getMonthPickerYears(current).map(year => `<option value="${year}" ${year === selectedYear ? "selected" : ""}>${year}</option>`).join("")}
        </select>
      </label>
      <div class="month-picker-grid">
        ${monthNames.map(item => `
          <button
            type="button"
            class="secondary month-picker-option ${Number(item.month) === selectedMonthNumber ? "active" : ""}"
            data-month-value="${item.month}"
          >
            ${escapeHtml(item.label)}
          </button>
        `).join("")}
      </div>
    </div>
  `;

  return new Promise(resolve => {
    showAppModal({
      title,
      contentHtml,
      actions: [{ label: "Annulla", value: null, className: "secondary" }]
    }).then(resolve);

    setTimeout(() => {
      document.querySelectorAll(".month-picker-option").forEach(button => {
        button.addEventListener("click", () => {
          const year = document.getElementById("monthPickerYear")?.value || String(selectedYear);
          const month = `${year}-${button.dataset.monthValue}`;
          document.getElementById("appModal")?.classList.add("hidden");
          document.getElementById("appModalActions").innerHTML = "";
          if (typeof onSelect === "function") onSelect(month);
          resolve(month);
        }, { once: true });
      });
    }, 0);
  });
}

function formatCurrency(value) {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR"
  }).format(value || 0);
}

function getCurrentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function getMonthFromDate(date) {
  return date.slice(0, 7);
}

function getMonthStartDate(month) {
  return `${month}-01`;
}

function getMonthEndDate(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  return `${month}-${String(lastDay).padStart(2, "0")}`;
}

function isDateInRange(date, fromDate, toDate) {
  if (!date) return false;
  if (fromDate && date < fromDate) return false;
  if (toDate && date > toDate) return false;
  return true;
}

function getExpensesForDateRange(fromDate, toDate) {
  return state.expenses.filter(expense => isDateInRange(expense.date, fromDate, toDate));
}

function getGenericReimbursementsForDateRange(fromDate, toDate) {
  return state.reimbursements.filter(reimbursement => isDateInRange(reimbursement.date, fromDate, toDate));
}

function getExpensesPeriodLabel() {
  if (!state.selectedExpensesDateFrom && !state.selectedExpensesDateTo) {
    return "tutto il periodo";
  }

  if (state.selectedExpensesDateFrom && state.selectedExpensesDateTo) {
    return `dal ${state.selectedExpensesDateFrom} al ${state.selectedExpensesDateTo}`;
  }

  if (state.selectedExpensesDateFrom) {
    return `dal ${state.selectedExpensesDateFrom}`;
  }

  return `fino al ${state.selectedExpensesDateTo}`;
}

function syncExpensesDateRangeWithMonth(month) {
  if (!month) {
    state.selectedExpensesDateFrom = "";
    state.selectedExpensesDateTo = "";
    return;
  }

  state.selectedExpensesMonth = month;
  state.selectedExpensesDateFrom = getMonthStartDate(month);
  state.selectedExpensesDateTo = getMonthEndDate(month);
}

function updateExpensesPeriodSummary() {
  const summary = document.getElementById("expensesPeriodSummary");
  if (!summary) return;

  if (state.selectedExpensesMonth && isSelectedExpensesRangeEqualToMonth(state.selectedExpensesMonth)) {
    summary.textContent = getMonthLabel(state.selectedExpensesMonth);
    return;
  }

  summary.textContent = getExpensesPeriodLabel();
}

function isSelectedExpensesRangeEqualToMonth(month) {
  if (!month) return false;
  return state.selectedExpensesDateFrom === getMonthStartDate(month)
    && state.selectedExpensesDateTo === getMonthEndDate(month);
}

function getQuickExpenseMonths() {
  const months = new Set(getMonthsWithExpenses());
  months.add(getCurrentMonth());
  if (state.selectedExpensesMonth) months.add(state.selectedExpensesMonth);
  return [...months].filter(Boolean).sort().reverse();
}

function getTargetYearMonth(dateString, monthsToAdd) {
  const [year, month] = dateString.split("-").map(Number);
  const zeroBasedTargetMonth = month - 1 + monthsToAdd;

  const targetYear = year + Math.floor(zeroBasedTargetMonth / 12);
  const targetMonthIndex = ((zeroBasedTargetMonth % 12) + 12) % 12;
  const targetMonth = targetMonthIndex + 1;

  return {
    year: targetYear,
    month: targetMonth,
    monthKey: `${targetYear}-${String(targetMonth).padStart(2, "0")}`
  };
}

function getInstallmentDate(dateString, monthsToAdd) {
  const [, , originalDay] = dateString.split("-").map(Number);
  const target = getTargetYearMonth(dateString, monthsToAdd);

  const lastDayOfTargetMonth = new Date(target.year, target.month, 0).getDate();
  const safeDay = Math.min(originalDay, lastDayOfTargetMonth);

  return `${target.monthKey}-${String(safeDay).padStart(2, "0")}`;
}


function shiftSelectedMonth(delta) {
  const [year, month] = state.selectedMonth.split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  state.selectedMonth = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  saveState();
  renderAll();
}

function getMonthLabel(month) {
  const [year, monthNumber] = month.split("-");
  const date = new Date(Number(year), Number(monthNumber) - 1, 1);
  return new Intl.DateTimeFormat("it-IT", {
    month: "long",
    year: "numeric"
  }).format(date);
}

function addMonthsToMonthKey(monthKey, delta) {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function getMonthRangeAround(referenceMonth, monthsBefore = 6, monthsAfter = 6) {
  const months = [];
  for (let offset = -monthsBefore; offset <= monthsAfter; offset++) {
    months.push(addMonthsToMonthKey(referenceMonth, offset));
  }
  return months;
}

function getMonthlyExpenses(month = state.selectedMonth) {
  return state.expenses.filter(expense => expense.month === month);
}

function getMonthsWithExpenses() {
  return [...new Set(state.expenses.map(expense => expense.month))]
    .filter(Boolean)
    .sort()
    .reverse();
}

function getHomeMonths() {
  const months = new Set(getMonthsWithExpenses());
  months.add(getCurrentMonth());
  return [...months].filter(Boolean).sort().reverse();
}

function ensureSelectedReportMonth() {
  const months = getMonthsWithExpenses();

  if (months.length === 0) {
    state.selectedReportMonth = "";
    return;
  }

  if (!state.selectedReportMonth || !months.includes(state.selectedReportMonth)) {
    state.selectedReportMonth = months[0];
  }
}

function ensureSelectedExpensesMonth() {
  const months = getQuickExpenseMonths();

  if (!state.selectedExpensesMonth) {
    state.selectedExpensesMonth = months[0] || getCurrentMonth();
  }

  if (!state.selectedExpensesDateFrom || !state.selectedExpensesDateTo) {
    syncExpensesDateRangeWithMonth(state.selectedExpensesMonth || getCurrentMonth());
  }
}


function roundPaymentBreakdownForTotal(paymentBreakdown, totalAmount) {
  const normalized = (paymentBreakdown || [])
    .map(item => ({
      method: item.method || "Altro",
      amount: roundToTwoDecimals(Number(item.amount || 0))
    }))
    .filter(item => item.amount > 0);

  const total = roundToTwoDecimals(Number(totalAmount || 0));

  if (normalized.length === 0) {
    return [{ method: "Bancomat", amount: total }];
  }

  const currentTotal = roundToTwoDecimals(normalized.reduce((sum, item) => sum + item.amount, 0));
  const difference = roundToTwoDecimals(total - currentTotal);

  if (Math.abs(difference) >= 0.01) {
    normalized[normalized.length - 1].amount = roundToTwoDecimals(normalized[normalized.length - 1].amount + difference);
  }

  return normalized.filter(item => item.amount > 0);
}

function normalizePaymentBreakdown(paymentBreakdown, totalAmount) {
  return roundPaymentBreakdownForTotal(paymentBreakdown, totalAmount);
}

function getPaymentMethodLabel(paymentBreakdown) {
  const validRows = (paymentBreakdown || []).filter(row => Number(row.amount || 0) > 0);
  if (validRows.length === 0) return "Bancomat";
  if (validRows.length === 1) return validRows[0].method || "Altro";
  return "Pagamento misto";
}

function getPaymentBreakdown(expense) {
  if (Array.isArray(expense.paymentBreakdown) && expense.paymentBreakdown.length > 0) {
    return normalizePaymentBreakdown(expense.paymentBreakdown, expense.amount);
  }

  return [{
    method: expense.paymentMethod || "Bancomat",
    amount: roundToTwoDecimals(Number(expense.amount || 0))
  }];
}

function getVoucherAmount(expense) {
  return roundToTwoDecimals(getPaymentBreakdown(expense).reduce((sum, row) => {
    return sum + (String(row.method || "").toLowerCase() === "voucher" ? Number(row.amount || 0) : 0);
  }, 0));
}

function getBudgetRelevantAmount(expense) {
  return roundToTwoDecimals(Math.max(0, Number(expense.amount || 0) - getVoucherAmount(expense)));
}

function getPaymentBreakdownText(expense) {
  return getPaymentBreakdown(expense)
    .map(row => `${escapeHtml(row.method)} ${formatCurrency(row.amount)}`)
    .join(" · ");
}

function splitPaymentBreakdownForInstallment(paymentBreakdown, installmentAmount, totalAmount) {
  const total = Number(totalAmount || 0);
  const amount = roundToTwoDecimals(Number(installmentAmount || 0));

  if (!total || total <= 0) {
    return [{ method: "Bancomat", amount }];
  }

  const rows = getPaymentBreakdown({ paymentBreakdown, amount: total });
  const splitRows = rows.map(row => ({
    method: row.method,
    amount: Math.floor(((Number(row.amount || 0) / total) * amount) * 100) / 100
  }));

  const currentTotal = roundToTwoDecimals(splitRows.reduce((sum, row) => sum + row.amount, 0));
  const difference = roundToTwoDecimals(amount - currentTotal);

  if (splitRows.length > 0) {
    splitRows[splitRows.length - 1].amount = roundToTwoDecimals(splitRows[splitRows.length - 1].amount + difference);
  }

  return splitRows.filter(row => row.amount > 0);
}

function getPaymentMethodOptions(selectedMethod = "Bancomat") {
  return paymentMethods.map(method => `
    <option value="${escapeAttributeForHtml(method)}" ${method === selectedMethod ? "selected" : ""}>
      ${escapeHtml(method)}
    </option>
  `).join("");
}

function getSelectOptions(values, selectedValue) {
  return values.map(value => `
    <option value="${escapeAttributeForHtml(value)}" ${value === selectedValue ? "selected" : ""}>
      ${escapeHtml(value)}
    </option>
  `).join("");
}

function collectExpenseAnalyticsFromForm(isMultiMonth = false) {
  const selectedRecurrence = document.getElementById("recurrenceType")?.value || (isMultiMonth ? "Plurimensile" : "Una tantum");
  return normalizeExpenseAnalytics({
    type: isMultiMonth ? "multi" : "single",
    merchant: document.getElementById("merchant")?.value || "",
    needType: document.getElementById("needType")?.value || "Utile",
    recurrenceType: selectedRecurrence,
    savingPotential: document.getElementById("savingPotential")?.value || "Parzialmente",
    tags: document.getElementById("expenseTags")?.value || ""
  });
}

function syncRecurrenceWithMultiMonth() {
  const isMultiMonth = document.getElementById("isMultiMonth");
  const recurrenceType = document.getElementById("recurrenceType");
  if (!isMultiMonth || !recurrenceType) return;

  if (isMultiMonth.checked) {
    recurrenceType.value = "Plurimensile";
    recurrenceType.disabled = true;
  } else {
    recurrenceType.disabled = false;
    if (recurrenceType.value === "Plurimensile") {
      recurrenceType.value = "Una tantum";
    }
  }
}

function isPaymentSplitModeActive() {
  const splitBox = document.getElementById("paymentSplitBox");
  return Boolean(splitBox && !splitBox.classList.contains("hidden"));
}

function showPaymentSplitModeFromSingle() {
  const amountInput = document.getElementById("amount");
  const singleMethod = document.getElementById("paymentMethod")?.value || "Bancomat";
  const totalAmount = amountInput?.value || "";

  paymentSplitRows = [
    { id: createId(), method: singleMethod, amount: totalAmount },
    { id: createId(), method: "Bancomat", amount: "" }
  ];

  const singleBox = document.getElementById("singlePaymentMethodBox");
  const splitBox = document.getElementById("paymentSplitBox");

  if (singleBox) singleBox.classList.add("hidden");
  if (splitBox) splitBox.classList.remove("hidden");

  renderPaymentSplitRows();
}

function hidePaymentSplitMode() {
  const singleBox = document.getElementById("singlePaymentMethodBox");
  const splitBox = document.getElementById("paymentSplitBox");

  if (singleBox) singleBox.classList.remove("hidden");
  if (splitBox) splitBox.classList.add("hidden");

  paymentSplitRows = [];
}

function renderPaymentSplitRows() {
  const container = document.getElementById("paymentSplitRows");
  if (!container) return;

  if (!Array.isArray(paymentSplitRows) || paymentSplitRows.length === 0) {
    paymentSplitRows = [{ id: createId(), method: "Bancomat", amount: "" }];
  }

  container.innerHTML = paymentSplitRows.map((row, index) => `
    <div class="payment-split-row" data-row-id="${escapeAttributeForHtml(row.id)}">
      <select class="payment-split-method" aria-label="Metodo pagamento">
        ${getPaymentMethodOptions(row.method)}
      </select>
      <input class="payment-split-amount" type="number" step="0.01" min="0" placeholder="Importo" value="${escapeAttributeForHtml(row.amount ?? "")}" aria-label="Importo metodo pagamento" />
      <button class="secondary small payment-remove-button" type="button" onclick="removePaymentSplitRow('${escapeAttributeForHtml(row.id)}')" ${paymentSplitRows.length === 1 ? "disabled" : ""}>-</button>
    </div>
  `).join("");
}

function syncPaymentSplitRowsFromDom() {
  const rows = [...document.querySelectorAll("#paymentSplitRows .payment-split-row")];
  if (rows.length === 0) return;

  paymentSplitRows = rows.map(row => ({
    id: row.dataset.rowId || createId(),
    method: row.querySelector(".payment-split-method")?.value || "Altro",
    amount: row.querySelector(".payment-split-amount")?.value || ""
  }));
}

function addPaymentSplitRow() {
  syncPaymentSplitRowsFromDom();
  paymentSplitRows.push({ id: createId(), method: "Bancomat", amount: "" });
  renderPaymentSplitRows();
}

function removePaymentSplitRow(id) {
  syncPaymentSplitRowsFromDom();
  paymentSplitRows = paymentSplitRows.filter(row => row.id !== id);

  if (paymentSplitRows.length === 0) {
    paymentSplitRows = [{ id: createId(), method: "Bancomat", amount: "" }];
  }

  renderPaymentSplitRows();
}

function resetPaymentSplitRows(totalAmount = "") {
  hidePaymentSplitMode();
  const amountInput = document.getElementById("amount");
  if (amountInput && totalAmount) amountInput.value = String(totalAmount);
}

function collectPaymentBreakdownFromForm(totalAmount) {
  const total = roundToTwoDecimals(Number(totalAmount || 0));

  if (!isPaymentSplitModeActive()) {
    const method = document.getElementById("paymentMethod")?.value || "Bancomat";
    return [{ method, amount: total }];
  }

  const rows = [...document.querySelectorAll("#paymentSplitRows .payment-split-row")];
  const breakdown = rows.map(row => ({
    method: row.querySelector(".payment-split-method")?.value || "Altro",
    amount: roundToTwoDecimals(Number(row.querySelector(".payment-split-amount")?.value || 0))
  })).filter(row => row.amount > 0);

  if (breakdown.length === 0) {
    alert("Inserisci almeno un metodo di pagamento con importo maggiore di zero.");
    return null;
  }

  const methodsTotal = roundToTwoDecimals(breakdown.reduce((sum, row) => sum + row.amount, 0));

  if (Math.abs(methodsTotal - total) >= 0.01) {
    alert(`La somma dei metodi di pagamento è ${formatCurrency(methodsTotal)}, ma l'importo totale è ${formatCurrency(total)}.`);
    return null;
  }

  return breakdown;
}

function getEditPaymentBreakdownRows(id) {
  const rows = [...document.querySelectorAll(`#editPaymentSplitRows-${CSS.escape(id)} .payment-split-row`)];
  return rows.map(row => ({
    method: row.querySelector(".payment-split-method")?.value || "Altro",
    amount: roundToTwoDecimals(Number(row.querySelector(".payment-split-amount")?.value || 0))
  })).filter(row => row.amount > 0);
}

function addEditPaymentSplitRow(id) {
  const container = document.getElementById(`editPaymentSplitRows-${id}`);
  if (!container) return;

  const rowId = createId();
  container.insertAdjacentHTML("beforeend", renderEditPaymentSplitRow(id, { id: rowId, method: "Bancomat", amount: "" }, false));
  updateEditPaymentRemoveButtons(id);
}

function removeEditPaymentSplitRow(id, rowId) {
  const container = document.getElementById(`editPaymentSplitRows-${id}`);
  if (!container) return;

  const row = container.querySelector(`[data-row-id="${CSS.escape(rowId)}"]`);
  if (row) row.remove();

  updateEditPaymentRemoveButtons(id);
}

function updateEditPaymentRemoveButtons(id) {
  const rows = [...document.querySelectorAll(`#editPaymentSplitRows-${CSS.escape(id)} .payment-split-row`)];
  rows.forEach(row => {
    const button = row.querySelector(".payment-remove-button");
    if (button) button.disabled = rows.length === 1;
  });
}

function renderEditPaymentSplitRow(expenseId, row, disabled = false) {
  const rowId = row.id || createId();
  return `
    <div class="payment-split-row" data-row-id="${escapeAttributeForHtml(rowId)}">
      <select class="payment-split-method" aria-label="Metodo pagamento" ${disabled ? "disabled" : ""}>
        ${getPaymentMethodOptions(row.method)}
      </select>
      <input class="payment-split-amount" type="number" step="0.01" min="0" placeholder="Importo" value="${Number(row.amount || 0)}" aria-label="Importo metodo pagamento" ${disabled ? "readonly" : ""} />
      <button class="secondary small payment-remove-button" type="button" onclick="removeEditPaymentSplitRow('${escapeAttributeForHtml(expenseId)}', '${escapeAttributeForHtml(rowId)}')" ${disabled ? "disabled" : ""}>-</button>
    </div>
  `;
}

function getTotal(expenses) {
  return expenses.reduce((sum, expense) => sum + Number(expense.amount), 0);
}

function isVoucherExpense(expense) {
  return getVoucherAmount(expense) >= Number(expense.amount || 0) && Number(expense.amount || 0) > 0;
}

function hasVoucherAmount(expense) {
  return getVoucherAmount(expense) > 0;
}

function getBudgetRelevantExpenses(expenses) {
  return expenses.filter(expense => getBudgetRelevantAmount(expense) > 0);
}

function getVoucherExpenses(expenses) {
  return expenses.filter(expense => hasVoucherAmount(expense));
}

function getBudgetRelevantTotal(expenses) {
  return roundToTwoDecimals(expenses.reduce((sum, expense) => sum + getBudgetRelevantAmount(expense), 0));
}

function getVoucherTotal(expenses) {
  return roundToTwoDecimals(expenses.reduce((sum, expense) => sum + getVoucherAmount(expense), 0));
}

function getReimbursementTotal(expenses) {
  return getVoucherTotal(expenses);
}

function getBudgetRelevantTotalsByCategory(expenses) {
  return expenses.reduce((acc, expense) => {
    acc[expense.category] = roundToTwoDecimals((acc[expense.category] || 0) + getBudgetRelevantAmount(expense));
    return acc;
  }, {});
}

function getVoucherTotalsByCategory(expenses) {
  return expenses.reduce((acc, expense) => {
    acc[expense.category] = roundToTwoDecimals((acc[expense.category] || 0) + getVoucherAmount(expense));
    return acc;
  }, {});
}

function getGenericReimbursementsForMonth(month) {
  return state.reimbursements.filter(reimbursement => reimbursement.month === month);
}

function getGenericReimbursementTotal(reimbursements) {
  return roundToTwoDecimals(reimbursements.reduce((sum, reimbursement) => sum + Number(reimbursement.amount || 0), 0));
}

function getGenericReimbursementTotalsByCategory(reimbursements) {
  return reimbursements.reduce((totals, reimbursement) => {
    totals[reimbursement.category] = (totals[reimbursement.category] || 0) + Number(reimbursement.amount || 0);
    return totals;
  }, {});
}

function getAllReimbursementTotal(expenses, genericReimbursements = []) {
  return roundToTwoDecimals(getReimbursementTotal(expenses) + getGenericReimbursementTotal(genericReimbursements));
}

function getNetBudgetTotal(expenses, genericReimbursements = []) {
  return roundToTwoDecimals(Math.max(0, getBudgetRelevantTotal(expenses) - getGenericReimbursementTotal(genericReimbursements)));
}

function getNetBudgetTotalsByCategory(expenses, genericReimbursements = []) {
  const totals = getBudgetRelevantTotalsByCategory(expenses);
  const genericTotals = getGenericReimbursementTotalsByCategory(genericReimbursements);

  state.categories.forEach(category => {
    totals[category] = roundToTwoDecimals(Math.max(0, Number(totals[category] || 0) - Number(genericTotals[category] || 0)));
  });

  return totals;
}

function getLinkedExpenses(expense) {
  if (!expense || expense.type !== "multi" || !expense.groupId) {
    return expense ? [expense] : [];
  }

  return state.expenses
    .filter(item => item.groupId === expense.groupId)
    .sort((a, b) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0));
}

function getMultiTotalAmount(expense) {
  if (!expense || expense.type !== "multi") {
    return Number(expense?.amount || 0);
  }

  if (expense.originalAmount !== undefined && expense.originalAmount !== null) {
    return Number(expense.originalAmount || 0);
  }

  return getTotal(getLinkedExpenses(expense));
}

function calculateTotalLimitFromCategories() {
  return state.categories.reduce((sum, category) => {
    return sum + Number(state.thresholds.categoryLimits[category] || 0);
  }, 0);
}

function syncTotalLimitWithCategories() {
  state.thresholds.totalLimit = calculateTotalLimitFromCategories();
}

function getTotalsByCategory(expenses) {
  return expenses.reduce((acc, expense) => {
    acc[expense.category] = (acc[expense.category] || 0) + Number(expense.amount);
    return acc;
  }, {});
}

function getThresholdStatus(spent, limit) {
  if (!limit || limit <= 0) {
    return { label: "Nessuna soglia", className: "warning", percentage: 0 };
  }

  const percentage = (spent / limit) * 100;

  if (percentage >= 100) {
    return { label: "Superata", className: "danger-status", percentage };
  }

  if (percentage >= 90) {
    return { label: "Quasi superata", className: "danger-status", percentage };
  }

  if (percentage >= 70) {
    return { label: "Attenzione", className: "warning", percentage };
  }

  return { label: "OK", className: "ok", percentage };
}

function getTodayDateString() {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function setDefaultDate() {
  const today = getTodayDateString();
  document.getElementById("date").value = today;
  const paidDate = document.getElementById("paidDate");
  if (paidDate) paidDate.value = today;
  lastCompetenceDateValue = today;

  const genericReimbursementDate = document.getElementById("genericReimbursementDate");
  if (genericReimbursementDate) {
    genericReimbursementDate.value = today;
  }
}

function syncPaidDateWithCompetenceDate() {
  const competenceDate = document.getElementById("date");
  const paidDate = document.getElementById("paidDate");
  if (!competenceDate || !paidDate) return;

  const nextCompetenceDate = competenceDate.value;
  const canAutoAlign = !paidDate.value || paidDate.value === lastCompetenceDateValue;

  if (canAutoAlign) {
    paidDate.value = nextCompetenceDate;
  }

  lastCompetenceDateValue = nextCompetenceDate;
}

function renderCategoryOptions() {
  sortCategoriesByOrder();
  const options = state.categories
    .map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`)
    .join("");

  const categorySelect = document.getElementById("category");
  categorySelect.innerHTML = options;

  const genericReimbursementCategory = document.getElementById("genericReimbursementCategory");
  if (genericReimbursementCategory) {
    genericReimbursementCategory.innerHTML = options;
  }
}

function renderInputSuggestions() {
  const merchantList = document.getElementById("merchantSuggestions");

  if (merchantList) {
    const merchants = [...new Set(state.expenses
      .map(expense => normalizeExpenseAnalytics(expense).merchant)
      .filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "it"))
      .slice(0, 40);

    merchantList.innerHTML = merchants
      .map(merchant => `<option value="${escapeAttributeForHtml(merchant)}"></option>`)
      .join("");
  }
}

// ---------------------------------------------------------------------------
// Movimenti banca da SMS: basket, estrazione dati e proposta di spesa.
// I messaggi entrano da tre porte: URL #sms=... (es. da MacroDroid),
// condivisione verso la PWA (Web Share Target), o pulsante "Incolla".
// Formato di riferimento: "Xxx Bank - La informiamo che e' stato eseguito
// un acquisto di EUR 20,40 il 05/08/26 ore 21:30 con la sua carta *****xxx"
// ---------------------------------------------------------------------------

function parseBankSms(text) {
  const message = String(text || "").replace(/\s+/g, " ").trim();
  if (!message) return null;

  // Importo: "EUR 20,40" oppure "20,40 EUR" oppure "€ 20,40" (virgola o
  // punto decimale, con eventuali separatori delle migliaia: 1.234,56).
  const amountMatch = message.match(/(?:EUR|€)\s*([\d.]+,\d{1,2}|\d+(?:[.,]\d{1,2})?)/i)
    || message.match(/([\d.]+,\d{1,2}|\d+(?:[.,]\d{1,2})?)\s*(?:EUR|€)/i);
  let amount = null;
  if (amountMatch) {
    let raw = amountMatch[1];
    if (raw.includes(",")) raw = raw.replace(/\./g, "").replace(",", ".");
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) amount = Math.round(value * 100) / 100;
  }

  // Data: "il 05/08/26" o "05/08/2026" (giorno/mese/anno).
  const dateMatch = message.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  let date = "";
  if (dateMatch) {
    const day = dateMatch[1].padStart(2, "0");
    const month = dateMatch[2].padStart(2, "0");
    const year = dateMatch[3].length === 2 ? `20${dateMatch[3]}` : dateMatch[3];
    const candidate = `${year}-${month}-${day}`;
    if (!Number.isNaN(new Date(candidate).getTime())) date = candidate;
  }

  const timeMatch = message.match(/ore\s+(\d{1,2}[:.]\d{2})/i);
  const operationMatch = message.match(/\b(acquisto|pagamento|prelievo|addebito|bonifico)\b/i);
  // Alcune banche indicano l'esercente con "presso NOME": se c'è lo usiamo.
  const merchantMatch = message.match(/presso\s+([A-Za-z0-9ÀÈÉÌÒÙàèéìòù' .&-]{2,40}?)(?=\s+(?:il|in data|con|alle|ore)\b|[.,]|$)/i);

  return {
    amount,
    date,
    time: timeMatch ? timeMatch[1].replace(".", ":") : "",
    operation: operationMatch ? operationMatch[1].toLowerCase() : "",
    merchant: merchantMatch ? merchantMatch[1].trim() : "",
    hasData: amount !== null || Boolean(date)
  };
}

function normalizeSmsForDedup(text) {
  return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function addSmsToBasket(text, source) {
  const message = String(text || "").trim();
  if (!message) return null;

  const normalized = normalizeSmsForDedup(message);
  const alreadyPresent = state.smsBasket.some(entry => normalizeSmsForDedup(entry.text) === normalized);
  if (alreadyPresent) return null;

  const entryId = `sms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  state.smsBasket.push({
    id: entryId,
    text: message,
    source: source || "manuale",
    receivedAt: new Date().toISOString()
  });
  // Il basket non cresce all'infinito: si tengono gli ultimi 30 messaggi.
  if (state.smsBasket.length > 30) {
    state.smsBasket = state.smsBasket.slice(-30);
  }
  saveState();
  return entryId;
}

// Legge eventuali messaggi in arrivo dall'URL: #sms=... (MacroDroid) oppure
// ?text=... / ?title=... (condivisione verso la PWA), poi pulisce l'URL.
// Restituisce gli id delle voci aggiunte (l'ultima è la più recente).
function ingestSmsFromUrl() {
  const addedIds = [];

  const hash = window.location.hash || "";
  const hashMatch = hash.match(/#sms=(.+)/);
  if (hashMatch) {
    let decoded = hashMatch[1];
    try { decoded = decodeURIComponent(hashMatch[1]); } catch { /* testo non codificato */ }
    const entryId = addSmsToBasket(decoded, "macrodroid");
    if (entryId) addedIds.push(entryId);
  }

  const params = new URLSearchParams(window.location.search);
  const sharedText = [params.get("title"), params.get("text")].filter(Boolean).join(" ").trim();
  if (sharedText) {
    const entryId = addSmsToBasket(sharedText, "condivisione");
    if (entryId) addedIds.push(entryId);
  }

  if (hashMatch || sharedText) {
    // Rimuove il messaggio dall'URL per non re-importarlo a ogni refresh.
    window.history.replaceState(null, "", window.location.pathname);
  }

  return addedIds;
}

// Compila automaticamente il form con un messaggio appena arrivato, ma solo
// se il form è ancora "libero" (importo vuoto): non si sovrascrive mai una
// spesa che l'utente sta già inserendo — in quel caso la voce resta nel
// basket, pronta con il pulsante Usa.
function autoApplySmsIfFormFree(entryId) {
  const amountInput = document.getElementById("amount");
  if (!amountInput || String(amountInput.value).trim() !== "") return false;
  useSmsFromBasket(entryId);
  return true;
}

async function pasteSmsFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (!text || !text.trim()) {
      appAlert("Gli appunti sono vuoti: copia prima il testo dell'SMS della banca.", "Incolla da SMS");
      return;
    }
    const entryId = addSmsToBasket(text, "appunti");
    if (entryId) {
      // Il messaggio incollato compila subito il form (se libero).
      if (!autoApplySmsIfFormFree(entryId)) renderSmsBasket();
    } else {
      appAlert("Questo messaggio è già presente tra i movimenti in attesa.", "Incolla da SMS");
    }
  } catch {
    appAlert("Non riesco a leggere gli appunti su questo dispositivo. In alternativa puoi condividere l'SMS verso questa app dal menu Condividi di Messaggi.", "Incolla da SMS");
  }
}
window.pasteSmsFromClipboard = pasteSmsFromClipboard;

function useSmsFromBasket(entryId) {
  const entry = state.smsBasket.find(item => item.id === entryId);
  if (!entry) return;

  const parsed = parseBankSms(entry.text);

  const amountInput = document.getElementById("amount");
  if (amountInput && parsed && parsed.amount !== null) amountInput.value = parsed.amount;

  const dateInput = document.getElementById("date");
  if (dateInput && parsed && parsed.date) dateInput.value = parsed.date;

  const paidDateInput = document.getElementById("paidDate");
  if (paidDateInput && parsed && parsed.date) paidDateInput.value = parsed.date;

  // La descrizione resta vuota: la compila l'utente (con l'aiuto
  // dell'autocompletamento). Se il messaggio contiene l'esercente
  // ("presso NOME"), solo quello viene proposto.
  const descriptionInput = document.getElementById("description");
  if (descriptionInput && !descriptionInput.value && parsed && parsed.merchant) {
    descriptionInput.value = parsed.merchant;
  }

  discardSmsFromBasket(entryId);

  const form = document.getElementById("expenseForm");
  if (form && typeof form.scrollIntoView === "function") {
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (amountInput) amountInput.focus();
}
window.useSmsFromBasket = useSmsFromBasket;

function discardSmsFromBasket(entryId) {
  state.smsBasket = state.smsBasket.filter(item => item.id !== entryId);
  saveState();
  renderSmsBasket();
}
window.discardSmsFromBasket = discardSmsFromBasket;

function renderSmsBasket() {
  const container = document.getElementById("smsBasket");
  if (!container) return;

  if (!state.smsBasket.length) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  container.classList.remove("hidden");
  container.innerHTML = `
    <div class="sms-basket-heading">
      <strong>📩 Movimenti banca in attesa</strong>
      <span>${state.smsBasket.length}</span>
    </div>
    ${state.smsBasket.map(entry => {
      const parsed = parseBankSms(entry.text);
      const summaryParts = [];
      if (parsed && parsed.amount !== null) summaryParts.push(formatCurrency(parsed.amount));
      if (parsed && parsed.date) summaryParts.push(parsed.date);
      if (parsed && parsed.time) summaryParts.push(`ore ${parsed.time}`);
      const summary = summaryParts.length ? summaryParts.join(" · ") : "Dati non riconosciuti";
      const sourceLabels = { macrodroid: "da link automatico", condivisione: "da condivisione", appunti: "incollato" };
      const sourceLabel = sourceLabels[entry.source] || "manuale";
      return `
        <div class="sms-basket-item">
          <div class="sms-basket-info">
            <strong>${escapeHtml(summary)} <span class="sms-basket-source">· ${escapeHtml(sourceLabel)}</span></strong>
            <span class="sms-basket-text">${escapeHtml(entry.text.length > 110 ? `${entry.text.slice(0, 110)}…` : entry.text)}</span>
          </div>
          <div class="sms-basket-actions">
            <button type="button" class="secondary small" onclick="useSmsFromBasket('${escapeAttribute(entry.id)}')">Usa</button>
            <button type="button" class="danger small" onclick="discardSmsFromBasket('${escapeAttribute(entry.id)}')">Scarta</button>
          </div>
        </div>
      `;
    }).join("")}
  `;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Autocompletamento non vincolante per Descrizione e Tag: suggerisce i
// valori già usati che iniziano con o contengono il testo digitato
// (ignorando maiuscole e accenti), ordinati per frequenza d'uso e recenza.
// Il testo libero resta sempre permesso: i suggerimenti sono solo scorciatoie.
// ---------------------------------------------------------------------------

function normalizeForSearch(value) {
  return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Valori distinti con conteggio d'uso e ultimo utilizzo, deduplicati in modo
// case-insensitive mantenendo la forma più usata.
function collectRankedValues(extractValues) {
  const stats = new Map();
  state.expenses.forEach(expense => {
    extractValues(expense).forEach(rawValue => {
      const value = String(rawValue || "").trim();
      if (!value) return;
      const key = normalizeForSearch(value);
      const entry = stats.get(key) || { value, count: 0, last: 0 };
      entry.count += 1;
      entry.last = Math.max(entry.last, getExpenseCreatedAtTime(expense));
      if (value !== entry.value && entry.count === 1) entry.value = value;
      stats.set(key, entry);
    });
  });
  return [...stats.values()]
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .map(entry => entry.value);
}

function getDescriptionSuggestionValues() {
  return collectRankedValues(expense => [expense.description]);
}

function getTagSuggestionValues() {
  return collectRankedValues(expense => normalizeExpenseAnalytics(expense).tags || []);
}

function setupAutocomplete({ inputId, getValues, tokenized = false }) {
  const input = document.getElementById(inputId);
  if (!input || input._autocompleteBound) return;
  input._autocompleteBound = true;
  input.setAttribute("autocomplete", "off");

  const anchor = input.closest("label") || input.parentElement;
  anchor.classList.add("autocomplete-anchor");

  const panel = document.createElement("div");
  panel.className = "autocomplete-panel hidden";
  input.insertAdjacentElement("afterend", panel);

  let matches = [];
  let activeIndex = -1;

  function currentToken() {
    if (!tokenized) return input.value.trim();
    const parts = input.value.split(",");
    return parts[parts.length - 1].trim();
  }

  function applyValue(value) {
    if (!tokenized) {
      input.value = value;
    } else {
      const parts = input.value.split(",");
      parts[parts.length - 1] = value;
      input.value = parts.map(part => part.trim()).filter(Boolean).join(", ");
    }
    closePanel();
    input.focus();
  }

  function closePanel() {
    panel.classList.add("hidden");
    panel.innerHTML = "";
    matches = [];
    activeIndex = -1;
  }

  function updatePanel() {
    const query = normalizeForSearch(currentToken());
    if (!query) { closePanel(); return; }

    const values = getValues();
    const starts = [];
    const contains = [];
    values.forEach(value => {
      const normalized = normalizeForSearch(value);
      if (normalized === query) return; // già scritto per intero
      if (normalized.startsWith(query)) starts.push(value);
      else if (normalized.includes(query)) contains.push(value);
    });
    matches = [...starts, ...contains].slice(0, 8);

    if (!matches.length) { closePanel(); return; }

    activeIndex = -1;
    panel.innerHTML = matches
      .map((value, index) => `<button type="button" class="autocomplete-item" data-suggestion-index="${index}">${escapeHtml(value)}</button>`)
      .join("");
    panel.classList.remove("hidden");
  }

  function highlight(index) {
    activeIndex = index;
    panel.querySelectorAll(".autocomplete-item").forEach((item, itemIndex) => {
      item.classList.toggle("active", itemIndex === activeIndex);
    });
  }

  input.addEventListener("input", updatePanel);

  input.addEventListener("keydown", event => {
    if (panel.classList.contains("hidden")) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      highlight(Math.min(activeIndex + 1, matches.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      highlight(Math.max(activeIndex - 1, 0));
    } else if (event.key === "Enter") {
      if (activeIndex >= 0) {
        event.preventDefault(); // non inviare il form: applica il suggerimento
        applyValue(matches[activeIndex]);
      } else {
        closePanel(); // Enter senza selezione: comportamento normale del form
      }
    } else if (event.key === "Escape") {
      closePanel();
    }
  });

  // Inghiotte il "click fantasma" che il browser genera a fine tocco:
  // quando il pannello si chiude, quel click atterrerebbe su ciò che sta
  // sotto (es. il pulsante "Salva spesa"), inviando il form senza volerlo.
  function swallowNextClick() {
    const swallow = clickEvent => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    // Se il click fantasma non arriva, rimuovi la guardia per non
    // mangiare il prossimo tocco reale dell'utente.
    window.setTimeout(() => {
      document.removeEventListener("click", swallow, { capture: true });
    }, 400);
  }

  // pointerdown: solo preventDefault, per non far perdere il focus
  // all'input (il blur chiuderebbe il pannello prima della scelta).
  panel.addEventListener("pointerdown", event => {
    event.preventDefault();
  });

  // La scelta si applica a fine tocco (pointerup), col pannello ancora
  // presente, e il click successivo viene neutralizzato.
  panel.addEventListener("pointerup", event => {
    const item = event.target.closest("[data-suggestion-index]");
    if (!item) return;
    event.preventDefault();
    swallowNextClick();
    applyValue(matches[Number(item.dataset.suggestionIndex)]);
  });

  input.addEventListener("blur", () => {
    window.setTimeout(closePanel, 150);
  });
}


// ---------------------------------------------------------------------------
// Dettatura spese: la voce diventa testo con il riconoscimento vocale del
// browser, il testo viene interpretato dal servizio su Vercel (che custodisce
// la chiave Gemini) e il risultato PRECOMPILA il form. Nessun salvataggio
// automatico: l'ultima parola resta sempre dell'utente.
//
// Indirizzo e parola segreta del servizio stanno in chiavi locali dedicate,
// non nello stato dell'app: così non finiscono nei backup JSON.
// ---------------------------------------------------------------------------

const AI_ENDPOINT_KEY = "spese-pwa-locale-ai-endpoint";
const AI_TOKEN_KEY = "spese-pwa-locale-ai-token";

function getAiConfig() {
  try {
    return {
      endpoint: localStorage.getItem(AI_ENDPOINT_KEY) || "",
      token: localStorage.getItem(AI_TOKEN_KEY) || ""
    };
  } catch {
    return { endpoint: "", token: "" };
  }
}

function setAiConfig(endpoint, token) {
  try {
    if (endpoint) localStorage.setItem(AI_ENDPOINT_KEY, endpoint);
    else localStorage.removeItem(AI_ENDPOINT_KEY);
    if (token) localStorage.setItem(AI_TOKEN_KEY, token);
    else localStorage.removeItem(AI_TOKEN_KEY);
    return true;
  } catch {
    return false;
  }
}

function isVoiceEntryConfigured() {
  return Boolean(getAiConfig().endpoint);
}

function getSpeechRecognition() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function setVoiceStatus(message, kind = "info") {
  const status = document.getElementById("voiceStatus");
  if (!status) return;
  if (!message) {
    status.classList.add("hidden");
    status.innerHTML = "";
    return;
  }
  status.classList.remove("hidden");
  status.className = `voice-status voice-${kind}`;
  status.innerHTML = message;
}

// Il blocco dettatura compare solo se il servizio è configurato.
function renderVoiceEntry() {
  const container = document.getElementById("voiceEntry");
  if (!container) return;

  if (!isVoiceEntryConfigured()) {
    container.classList.add("hidden");
    return;
  }

  container.classList.remove("hidden");
  const voiceButton = document.getElementById("voiceButton");
  if (voiceButton && !getSpeechRecognition()) {
    // Senza riconoscimento vocale (es. alcuni browser) resta la via scritta.
    voiceButton.classList.add("hidden");
    const typeRow = document.getElementById("voiceTypeRow");
    const typeButton = document.getElementById("voiceTypeButton");
    if (typeRow) typeRow.classList.remove("hidden");
    if (typeButton) typeButton.classList.add("hidden");
  }
}

let activeRecognition = null;

function startVoiceEntry() {
  const Recognition = getSpeechRecognition();
  if (!Recognition) {
    setVoiceStatus("Questo browser non supporta la dettatura: usa \"Scrivi a parole\".", "error");
    return;
  }
  if (activeRecognition) {
    activeRecognition.stop();
    return;
  }

  const recognition = new Recognition();
  recognition.lang = "it-IT";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  const button = document.getElementById("voiceButton");
  let finalTranscript = "";

  recognition.onstart = () => {
    activeRecognition = recognition;
    if (button) {
      button.classList.add("listening");
      button.textContent = "⏹ Sto ascoltando… tocca per fermare";
    }
    setVoiceStatus("Parla pure: importo, cosa e quando. Es. \"dodici euro di pizza ieri\".", "info");
  };

  recognition.onresult = event => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const chunk = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalTranscript += chunk;
      else interim += chunk;
    }
    const shown = (finalTranscript + interim).trim();
    if (shown) setVoiceStatus(`“${escapeHtml(shown)}”`, "info");
  };

  recognition.onerror = event => {
    const reason = event.error === "not-allowed"
      ? "Permesso microfono negato: autorizzalo nelle impostazioni del browser."
      : event.error === "no-speech"
        ? "Non ho sentito nulla: riprova."
        : "Dettatura non riuscita: riprova o scrivi a parole.";
    setVoiceStatus(escapeHtml(reason), "error");
  };

  recognition.onend = () => {
    activeRecognition = null;
    if (button) {
      button.classList.remove("listening");
      button.textContent = "🎤 Detta la spesa";
    }
    const text = finalTranscript.trim();
    if (text) interpretExpenseText(text, "voce");
  };

  try {
    recognition.start();
  } catch {
    setVoiceStatus("Dettatura già in corso.", "error");
  }
}

// Invia la frase al servizio e precompila il form con quanto riconosciuto.
async function interpretExpenseText(text, source = "testo") {
  const { endpoint, token } = getAiConfig();
  if (!endpoint) {
    setVoiceStatus("Configura prima l'indirizzo del servizio in Impostazioni.", "error");
    return;
  }
  if (!navigator.onLine) {
    setVoiceStatus("Sei offline: la dettatura ha bisogno della rete. Inserisci la spesa dal form.", "error");
    return;
  }

  setVoiceStatus(`Interpreto “${escapeHtml(text)}”…`, "info");

  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers["X-App-Token"] = token;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text,
        categories: state.categories,
        today: getTodayDateString()
      }),
      signal: controller.signal
    });
    window.clearTimeout(timeout);

    if (!response.ok) {
      let detail = "";
      try {
        const payload = await response.json();
        detail = payload && payload.error ? ` ${payload.error}` : "";
      } catch { /* risposta non JSON */ }
      setVoiceStatus(`Il servizio ha risposto ${response.status}.${escapeHtml(detail)}`, "error");
      return;
    }

    const parsed = await response.json();
    applyParsedExpense(parsed, text, source);
  } catch (error) {
    const message = error && error.name === "AbortError"
      ? "Il servizio non ha risposto in tempo."
      : "Non riesco a contattare il servizio di interpretazione.";
    setVoiceStatus(escapeHtml(message), "error");
  }
}

function applyParsedExpense(parsed, originalText, source) {
  if (!parsed || typeof parsed !== "object") {
    setVoiceStatus("Risposta non valida dal servizio.", "error");
    return;
  }

  const filled = [];
  const missing = [];

  const amountInput = document.getElementById("amount");
  if (amountInput) {
    if (Number.isFinite(Number(parsed.amount)) && Number(parsed.amount) > 0) {
      amountInput.value = Number(parsed.amount);
      filled.push(`importo ${formatCurrency(Number(parsed.amount))}`);
    } else {
      missing.push("importo");
    }
  }

  if (parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) {
    const dateInput = document.getElementById("date");
    const paidDateInput = document.getElementById("paidDate");
    if (dateInput) dateInput.value = parsed.date;
    if (paidDateInput) paidDateInput.value = parsed.date;
    filled.push(`data ${parsed.date}`);
  }

  const categorySelect = document.getElementById("category");
  if (categorySelect) {
    if (parsed.category && state.categories.includes(parsed.category)) {
      categorySelect.value = parsed.category;
      filled.push(`categoria ${parsed.category}`);
    } else {
      missing.push("categoria");
    }
  }

  const descriptionInput = document.getElementById("description");
  if (descriptionInput && parsed.description) {
    descriptionInput.value = parsed.description;
    filled.push("descrizione");
  }

  const notes = parsed.notes ? ` · nota: ${escapeHtml(parsed.notes)}` : "";
  const missingText = missing.length
    ? ` <strong>Da completare: ${escapeHtml(missing.join(" e "))}.</strong>`
    : " Controlla e salva.";

  setVoiceStatus(
    `Da ${escapeHtml(source)}: “${escapeHtml(originalText)}”<br>Compilati: ${escapeHtml(filled.join(" · ") || "nulla")}.${missingText}${notes}`,
    missing.length ? "warn" : "ok"
  );

  const focusTarget = missing.includes("importo")
    ? amountInput
    : (missing.includes("categoria") ? categorySelect : descriptionInput);
  if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
}

// ----- Impostazioni del servizio -----

function renderAiSettings() {
  const endpointInput = document.getElementById("aiEndpointInput");
  const tokenInput = document.getElementById("aiTokenInput");
  if (!endpointInput || !tokenInput) return;

  const { endpoint, token } = getAiConfig();
  endpointInput.value = endpoint;
  tokenInput.value = token;
  setAiConfigStatus(endpoint
    ? "Servizio configurato: il blocco dettatura è attivo nella sezione Aggiungi."
    : "Non configurato: la dettatura resta nascosta.", endpoint ? "ok" : "info");
}

function setAiConfigStatus(message, kind = "info") {
  const status = document.getElementById("aiConfigStatus");
  if (!status) return;
  status.className = `ai-config-status ai-${kind}`;
  status.textContent = message;
}

function saveAiConfig() {
  const endpointInput = document.getElementById("aiEndpointInput");
  const tokenInput = document.getElementById("aiTokenInput");
  if (!endpointInput || !tokenInput) return;

  const endpoint = endpointInput.value.trim();
  const token = tokenInput.value.trim();

  if (endpoint && !/^https:\/\//i.test(endpoint)) {
    setAiConfigStatus("L'indirizzo deve iniziare con https://", "error");
    return;
  }

  if (setAiConfig(endpoint, token)) {
    setAiConfigStatus(endpoint ? "Salvato su questo dispositivo." : "Configurazione rimossa.", "ok");
    renderVoiceEntry();
  } else {
    setAiConfigStatus("Non riesco a salvare la configurazione.", "error");
  }
}

function clearAiConfig() {
  setAiConfig("", "");
  const endpointInput = document.getElementById("aiEndpointInput");
  const tokenInput = document.getElementById("aiTokenInput");
  if (endpointInput) endpointInput.value = "";
  if (tokenInput) tokenInput.value = "";
  setAiConfigStatus("Configurazione rimossa da questo dispositivo.", "ok");
  renderVoiceEntry();
}

async function testAiConfig() {
  const endpointInput = document.getElementById("aiEndpointInput");
  const tokenInput = document.getElementById("aiTokenInput");
  const endpoint = endpointInput ? endpointInput.value.trim() : "";
  const token = tokenInput ? tokenInput.value.trim() : "";

  if (!endpoint) {
    setAiConfigStatus("Inserisci prima l'indirizzo del servizio.", "error");
    return;
  }

  setAiConfigStatus("Provo… (attendo al massimo 25 secondi)", "info");

  try {
    const headers = { "Content-Type": "application/json" };
    if (token) headers["X-App-Token"] = token;

    // Senza un tempo massimo, se il servizio non risponde la prova resta
    // appesa a "Provo…" senza dire nulla di utile.
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 25000);

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "prova: dieci euro di caffè oggi",
        categories: state.categories,
        today: getTodayDateString()
      }),
      signal: controller.signal
    });
    window.clearTimeout(timeout);

    if (!response.ok) {
      // Il dettaglio del server è la parte utile: va mostrato, non nascosto.
      let detail = "";
      try {
        const payload = await response.json();
        if (payload) {
          if (payload.error) detail += ` ${payload.error}`;
          if (payload.originRicevuta) detail += ` Origine inviata dall'app: ${payload.originRicevuta}.`;
          if (Array.isArray(payload.originAmmesse) && payload.originAmmesse.length) {
            detail += ` Ammesse su Vercel: ${payload.originAmmesse.join(", ")}.`;
          }
        }
      } catch { /* risposta non JSON */ }
      setAiConfigStatus(`Il servizio ha risposto ${response.status}.${detail || " Controlla indirizzo, parola segreta e origine autorizzata su Vercel."}`, "error");
      return;
    }

    const parsed = await response.json();
    const amount = Number(parsed.amount);
    setAiConfigStatus(
      Number.isFinite(amount) && amount > 0
        ? `Connessione riuscita: la frase di prova è stata letta come ${formatCurrency(amount)}${parsed.category ? ` in ${parsed.category}` : ""}.`
        : "Connessione riuscita, ma la frase di prova non è stata interpretata: verifica il modello configurato su Vercel.",
      Number.isFinite(amount) && amount > 0 ? "ok" : "warn"
    );
  } catch (error) {
    setAiConfigStatus(
      error && error.name === "AbortError"
        ? "Il servizio non ha risposto entro 25 secondi: guarda i Logs del progetto su Vercel, di solito è la chiamata a Gemini che fallisce (nome del modello o chiave)."
        : "Non riesco a contattare il servizio: controlla l'indirizzo e che l'origine del sito sia autorizzata su Vercel.",
      "error"
    );
  }
}

function renderHomeMonthSelect() {
  const select = document.getElementById("homeMonthSelect");
  if (!select) return;

  const months = getHomeMonths();

  if (!state.selectedMonth || !months.includes(state.selectedMonth)) {
    state.selectedMonth = getCurrentMonth();
  }

  select.innerHTML = months
    .map(month => `
      <option value="${month}" ${month === state.selectedMonth ? "selected" : ""}>
        ${getMonthLabel(month)}
      </option>
    `)
    .join("");
  renderMonthPickerButton("homeMonthPickerButton", state.selectedMonth);
}


// ---------------------------------------------------------------------------
// Stato del mese (Home): confronto proattivo del ritmo di spesa del mese
// corrente con lo storico, tramite "pacing cumulato": il cumulato di oggi
// (giorno D) si confronta con il cumulato storico allo STESSO giorno D.
// Questo rende il confronto robusto rispetto alle spese fisse di inizio
// mese (es. affitto il giorno 1), che una proiezione lineare distorcerebbe.
// ---------------------------------------------------------------------------

function getDayFromDateString(dateString) {
  const day = Number(String(dateString || "").slice(8, 10));
  return Number.isFinite(day) ? day : 0;
}

// Cumulato lordo del mese fino al giorno indicato (opzionale: una categoria).
function getMonthCumulativeAtDay(month, day, category = null) {
  return roundToTwoDecimals(state.expenses
    .filter(e => e.month === month
      && (!category || e.category === category)
      && getDayFromDateString(e.date) <= day)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0));
}

function getMonthGrossTotal(month, category = null) {
  return getMonthCumulativeAtDay(month, 31, category);
}

// Mesi di storico utilizzabili come riferimento: solo quelli precedenti al
// mese corrente in cui l'app è stata realmente usata. Un mese che contiene
// soltanto rate generate automaticamente (plurimensili/ricorrenti) non
// rappresenta le abitudini di spesa e falserebbe il confronto, quindi
// richiediamo un minimo di spese registrate manualmente.
const PACING_MIN_MANUAL_EXPENSES = 5;

function getPacingHistoryMonths(currentMonth) {
  const monthly = {};
  state.expenses.forEach(e => {
    if (!e.month || e.month >= currentMonth) return;
    monthly[e.month] = monthly[e.month] || { manual: 0 };
    // Le rate auto-generate hanno type "multi" o una ricorrenza impostata:
    // non contano come segnale di utilizzo reale in quel mese.
    const isGenerated = e.type === "multi" || (e.recurrenceType && e.recurrenceType !== "Una tantum");
    if (!isGenerated) monthly[e.month].manual += 1;
  });

  return Object.keys(monthly)
    .filter(month => monthly[month].manual >= PACING_MIN_MANUAL_EXPENSES)
    .sort()
    .slice(-6);
}

function medianOf(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Riferimento storico: media con pochi mesi, mediana da 4 in su (così un
// mese eccezionale, es. una vacanza, non inquina il riferimento).
function pacingReference(values) {
  if (!values.length) return 0;
  return values.length >= 4 ? medianOf(values) : values.reduce((s, v) => s + v, 0) / values.length;
}

function getMonthPacing(category = null) {
  const currentMonth = getCurrentMonth();
  const day = new Date().getDate();
  const historyMonths = getPacingHistoryMonths(currentMonth);
  if (!historyMonths.length) return null;

  const currentCum = getMonthCumulativeAtDay(currentMonth, day, category);
  const refCumAtDay = pacingReference(historyMonths.map(m => getMonthCumulativeAtDay(m, day, category)));
  const refTotal = pacingReference(historyMonths.map(m => getMonthGrossTotal(m, category)));

  const ratio = refCumAtDay > 0 ? currentCum / refCumAtDay : (currentCum > 0 ? Infinity : 1);
  // Proiezione "a ritmo": totale storico riscalato sul ritmo attuale.
  const projection = refCumAtDay > 0
    ? roundToTwoDecimals(refTotal * ratio)
    : roundToTwoDecimals(currentCum);

  return {
    month: currentMonth, day, historyCount: historyMonths.length,
    currentCum, refCumAtDay: roundToTwoDecimals(refCumAtDay),
    refTotal: roundToTwoDecimals(refTotal), ratio, projection
  };
}

function pacingStatus(pacing, limitForRed = 0) {
  if (!pacing) return { icon: "⚪", label: "storico insufficiente", className: "pace-none" };
  const overLimit = limitForRed > 0 && pacing.projection > limitForRed;
  if (pacing.ratio > 1.25 || overLimit) return { icon: "🔴", label: "sopra il ritmo abituale", className: "pace-red" };
  if (pacing.ratio > 1.10) return { icon: "🟡", label: "leggermente sopra il ritmo", className: "pace-yellow" };
  return { icon: "🟢", label: "in linea con lo storico", className: "pace-green" };
}

function getExpectedMonthlyIncome(month) {
  const current = (state.incomes || []).filter(i => i.month === month)
    .reduce((s, i) => s + Number(i.amount || 0), 0);
  if (current > 0) return roundToTwoDecimals(current);
  const byMonth = {};
  (state.incomes || []).forEach(i => { if (i.month < month) byMonth[i.month] = (byMonth[i.month] || 0) + Number(i.amount || 0); });
  const values = Object.values(byMonth);
  return values.length ? roundToTwoDecimals(pacingReference(values)) : 0;
}

function renderMonthStatus() {
  const container = document.getElementById("monthStatus");
  if (!container) return;

  const badge = document.getElementById("monthStatusBadge");

  const pacing = getMonthPacing();
  if (!pacing) {
    if (badge) {
      badge.textContent = "⚪ storico insufficiente";
      badge.className = "month-status-badge pace-none";
    }
    container.innerHTML = `<p class="empty">Il semaforo si attiva quando c'è almeno un mese di storico con cui confrontarsi.</p>`;
    return;
  }

  const totalLimit = Number(state.thresholds.totalLimit || 0);
  const status = pacingStatus(pacing, totalLimit);
  // Riepilogo compatto visibile anche a pannello chiuso.
  if (badge) {
    badge.textContent = `${status.icon} ${status.label}`;
    badge.className = `month-status-badge ${status.className}`;
  }
  const income = getExpectedMonthlyIncome(pacing.month);
  const projectedSaving = income > 0 ? roundToTwoDecimals(income - pacing.projection) : null;
  const deltaVsRef = roundToTwoDecimals(pacing.currentCum - pacing.refCumAtDay);

  // Categorie con il ritmo più anomalo: solo quelle con storico e importi
  // significativi, ordinate per eccedenza in euro rispetto al riferimento.
  const anomalies = state.categories
    .map(category => {
      const p = getMonthPacing(category);
      if (!p || p.refTotal < 30 || p.refCumAtDay < 10) return null;
      return { category, p, excess: roundToTwoDecimals(p.currentCum - p.refCumAtDay) };
    })
    .filter(item => item && item.p.ratio > 1.10 && item.excess >= 10)
    .sort((a, b) => b.excess - a.excess)
    .slice(0, 3);

  container.innerHTML = `
    <div class="month-status-head ${status.className}">
      <span class="pace-icon">${status.icon}</span>
      <div>
        <strong>${escapeHtml(getMonthLabel(pacing.month))}: ${escapeHtml(status.label)}</strong>
        <div class="pace-sub">Al giorno ${pacing.day}: ${formatCurrency(pacing.currentCum)} spesi · di solito a questo punto: ${formatCurrency(pacing.refCumAtDay)} (${deltaVsRef >= 0 ? "+" : ""}${formatCurrency(deltaVsRef)})</div>
      </div>
    </div>
    <div class="month-status-grid">
      <div class="multi-summary-item">
        <span>Proiezione fine mese</span>
        <strong>${formatCurrency(pacing.projection)}</strong>
      </div>
      <div class="multi-summary-item">
        <span>Mese tipico</span>
        <strong>${formatCurrency(pacing.refTotal)}</strong>
      </div>
      ${totalLimit > 0 ? `
      <div class="multi-summary-item">
        <span>Vs soglia (${formatCurrency(totalLimit)})</span>
        <strong class="${pacing.projection > totalLimit ? "pace-red-text" : "pace-green-text"}">${pacing.projection > totalLimit ? "+" : ""}${formatCurrency(roundToTwoDecimals(pacing.projection - totalLimit))}</strong>
      </div>` : ""}
      ${projectedSaving !== null ? `
      <div class="multi-summary-item">
        <span>Risparmio previsto</span>
        <strong class="${projectedSaving >= 0 ? "pace-green-text" : "pace-red-text"}">${formatCurrency(projectedSaving)}</strong>
      </div>` : ""}
    </div>
    ${anomalies.length ? `
      <div class="pace-anomalies">
        <strong>Categorie sopra il ritmo:</strong>
        ${anomalies.map(a => `
          <span class="pace-anomaly">${escapeHtml(a.category)} +${formatCurrency(a.excess)} <em>(${Math.round((a.p.ratio - 1) * 100)}% oltre)</em></span>
        `).join("")}
      </div>` : `<div class="pace-anomalies pace-all-ok">Nessuna categoria fuori ritmo in modo significativo.</div>`}
    <p class="hint">Confronto sul ritmo cumulato: la spesa di oggi è paragonata a quanto avevi speso, in media, allo stesso giorno nei mesi passati (${pacing.historyCount} mesi di storico${pacing.historyCount >= 4 ? ", mediana" : ", media"}).</p>
  `;
}

function renderDashboard() {
  syncTotalLimitWithCategories();
  renderHomeMonthSelect();
  renderMonthStatus();

  const month = state.selectedMonth;
  const expenses = getMonthlyExpenses(month);
  const genericReimbursements = getGenericReimbursementsForMonth(month);
  const grossTotal = getTotal(expenses);
  const voucherTotal = getVoucherTotal(expenses);
  const genericReimbursementTotal = getGenericReimbursementTotal(genericReimbursements);
  const total = getNetBudgetTotal(expenses, genericReimbursements);
  const limit = Number(state.thresholds.totalLimit || 0);
  const status = getThresholdStatus(total, limit);

  document.getElementById("currentMonthLabel").textContent = getMonthLabel(month);
  const selectedMonthLabel = document.getElementById("selectedMonthLabel");
  if (selectedMonthLabel) {
    selectedMonthLabel.textContent = getMonthLabel(month);
  }
  document.getElementById("monthlyTotal").textContent = formatCurrency(total);
  document.getElementById("monthlyBudget").textContent = formatCurrency(limit);
  document.getElementById("monthlyGrossTotal").textContent = formatCurrency(grossTotal);
  document.getElementById("monthlyNetTotalDetail").textContent = formatCurrency(total);
  document.getElementById("monthlyVoucherTotal").textContent = formatCurrency(voucherTotal);
  document.getElementById("monthlyGenericReimbursementTotal").textContent = formatCurrency(genericReimbursementTotal);

  const progress = limit > 0 ? Math.min((total / limit) * 100, 100) : 0;
  document.getElementById("monthlyProgressBar").style.width = `${progress}%`;
  document.getElementById("monthlyStatus").textContent =
    limit > 0
      ? `${Math.round(status.percentage)}% del budget utilizzato — ${status.label}`
      : "Imposta le soglie nella sezione Soglie";

  renderCriticalCategories(expenses, genericReimbursements);
  renderLatestExpenses();
}

function renderCriticalCategories(expenses, genericReimbursements = []) {
  const container = document.getElementById("criticalCategories");
  const totalsByCategory = getNetBudgetTotalsByCategory(expenses, genericReimbursements);
  const voucherTotalsByCategory = getVoucherTotalsByCategory(expenses);
  const genericReimbursementTotalsByCategory = getGenericReimbursementTotalsByCategory(genericReimbursements);

  const critical = state.categories
    .map(category => {
      const spent = totalsByCategory[category] || 0;
      const voucherSpent = voucherTotalsByCategory[category] || 0;
      const genericReimbursementSpent = genericReimbursementTotalsByCategory[category] || 0;
      const limit = Number(state.thresholds.categoryLimits[category] || 0);
      const status = getThresholdStatus(spent, limit);
      return { category, spent, voucherSpent, genericReimbursementSpent, limit, status };
    })
    .filter(item => item.status.percentage >= 70)
    .sort((a, b) => b.status.percentage - a.status.percentage);

  if (critical.length === 0) {
    container.innerHTML = `<p class="empty">Nessuna categoria critica.</p>`;
    return;
  }

  container.innerHTML = critical
    .map(item => `
      <div class="report-row">
        <div>
          <strong>${escapeHtml(item.category)}</strong><br>
          <span>Budget: ${formatCurrency(item.spent)} su ${formatCurrency(item.limit)}</span>
          ${(item.voucherSpent > 0 || item.genericReimbursementSpent > 0) ? `
            <br>
            ${item.voucherSpent > 0 ? `<span class="voucher-note">Voucher esclusi: ${formatCurrency(item.voucherSpent)}</span>` : ""}
            ${item.voucherSpent > 0 && item.genericReimbursementSpent > 0 ? " · " : ""}
            ${item.genericReimbursementSpent > 0 ? `<span class="reimbursement-note">Rimborsi generici detratti: ${formatCurrency(item.genericReimbursementSpent)}</span>` : ""}
          ` : ""}
        </div>
        <span class="badge ${item.status.className}">${item.status.label}</span>
      </div>
    `)
    .join("");
}

function getExpenseInsertedAt(expense) {
  const activityValue = new Date(getExpenseActivityDate(expense)).getTime();
  if (Number.isFinite(activityValue)) return activityValue;

  const dateValue = expense?.date ? new Date(expense.date).getTime() : 0;
  return Number.isFinite(dateValue) ? dateValue : 0;
}

// Timestamp di INSERIMENTO della spesa (createdAt), distinto dalla data di
// competenza (expense.date) e dalla data di ultima attività/modifica.
function getExpenseCreatedAtTime(expense) {
  const raw = expense?.createdAt || expense?.insertedAt || expense?.activityAt || expense?.date;
  const value = raw ? new Date(raw).getTime() : 0;
  return Number.isFinite(value) ? value : 0;
}

// Giorno LOCALE di inserimento in formato YYYY-MM-DD, coerente con
// getTodayDateString (i timestamp sono in UTC, il giorno va calcolato
// nel fuso locale per non sbagliare le spese inserite vicino a mezzanotte).
function getExpenseCreatedDateString(expense) {
  const time = getExpenseCreatedAtTime(expense);
  if (!time) return "";
  const created = new Date(time);
  const year = created.getFullYear();
  const month = String(created.getMonth() + 1).padStart(2, "0");
  const day = String(created.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function renderLatestExpenses() {
  const container = document.getElementById("latestExpenses");
  const today = getTodayDateString();

  // Cronologia di INSERIMENTO: si ordina e si raggruppa per quando la
  // spesa è stata registrata nell'app, non per la data di competenza.
  // Le rate future generate automaticamente (plurimensili/ricorrenti)
  // hanno una data di inserimento sintetica nel futuro: si escludono,
  // compariranno in cronologia quando arriva il loro giorno.
  const sortedByInsertion = [...state.expenses]
    .filter(expense => {
      const createdDate = getExpenseCreatedDateString(expense);
      return createdDate && createdDate <= today;
    })
    .sort((a, b) =>
      getExpenseCreatedAtTime(b) - getExpenseCreatedAtTime(a)
      || new Date(b.date) - new Date(a.date)
    );

  const insertedTodayAll = sortedByInsertion.filter(expense => getExpenseCreatedDateString(expense) === today);
  const insertedOtherAll = sortedByInsertion.filter(expense => getExpenseCreatedDateString(expense) !== today);

  const insertedToday = insertedTodayAll.slice(0, 10);
  const insertedOther = insertedOtherAll.slice(0, 10);

  if (insertedToday.length === 0 && insertedOther.length === 0) {
    container.innerHTML = `<p class="empty">Non hai ancora inserito spese.</p>`;
    return;
  }

  const todayCountLabel = insertedTodayAll.length > insertedToday.length
    ? `${insertedToday.length} di ${insertedTodayAll.length}`
    : `${insertedToday.length}`;

  const todaySection = `
    <div class="latest-expense-section today-expense-section">
      <div class="latest-expense-heading">
        <strong>Inserite oggi</strong>
        <span>${todayCountLabel}</span>
      </div>
      ${insertedToday.length > 0
        ? insertedToday.map(expense => renderExpenseRow(expense, true, { markToday: true })).join("")
        : `<p class="empty">Nessuna spesa inserita oggi.</p>`}
    </div>
  `;

  const otherSection = insertedOther.length > 0
    ? `
      <div class="latest-expense-section">
        <div class="latest-expense-heading">
          <strong>Giorni precedenti</strong>
          <span>${insertedOther.length}</span>
        </div>
        ${insertedOther.map(expense => renderExpenseRow(expense, true)).join("")}
      </div>
    `
    : "";

  container.innerHTML = todaySection + otherSection;
}

function renderExpenseRow(expense, showDelete = false, options = {}) {
  const dateLabel = options.markToday && expense.date === getTodayDateString()
    ? `${expense.date} (oggi)`
    : expense.date;

  const multiInfo = expense.type === "multi"
    ? `<span><span class="badge info">Quota ${expense.installmentNumber}/${expense.installmentTotal}</span></span>`
    : "";

  const voucherAmount = getVoucherAmount(expense);
  const budgetAmount = getBudgetRelevantAmount(expense);
  const paymentInfo = getPaymentBreakdown(expense).length > 1
    ? `<span class="payment-breakdown">${getPaymentBreakdownText(expense)}</span>`
    : "";

  const voucherInfo = voucherAmount > 0
    ? `<span class="voucher-note">Voucher esclusi dal budget: ${formatCurrency(voucherAmount)}${budgetAmount > 0 ? ` · Budget: ${formatCurrency(budgetAmount)}` : ""}</span>`
    : "";

  const multiTotalInfo = expense.type === "multi"
    ? `<span class="multi-total-note">Importo complessivo: ${formatCurrency(getMultiTotalAmount(expense))}</span>`
    : "";
  const analytics = normalizeExpenseAnalytics(expense);
  const analyticsMeta = `
    <div class="expense-analytics-meta">
      ${analytics.merchant ? `<span class="badge info">${escapeHtml(analytics.merchant)}</span>` : ""}
      <span class="badge">${escapeHtml(analytics.needType)}</span>
      <span class="badge">${escapeHtml(analytics.recurrenceType)}</span>
      <span class="badge ${analytics.savingPotential === "Sì" ? "warning" : analytics.savingPotential === "No" ? "ok" : "info"}">Risparmio: ${escapeHtml(analytics.savingPotential)}</span>
    </div>
  `;

  const actions = showDelete
    ? `
      <details class="expense-action-menu">
        <summary class="icon-button menu-trigger" title="Azioni" aria-label="Azioni">⋯</summary>
        <div class="expense-actions icon-actions action-menu-panel">
          <button class="icon-button" onclick="startEditExpense('${expense.id}')" title="Modifica" aria-label="Modifica">✏️</button>
          <button class="icon-button repeat-icon" onclick="duplicateExpense('${expense.id}')" title="Ripeti/Duplica" aria-label="Ripeti o duplica spesa">🔁</button>
          <button class="icon-button" onclick="startReimbursementFromExpense('${expense.id}')" title="Rimborso" aria-label="Rimborso">↩️</button>
          <button class="icon-button danger" onclick="deleteExpense('${expense.id}')" title="Cancella" aria-label="Cancella">🗑️</button>
        </div>
      </details>
    `
    : "";

  return `
    <div class="expense-row">
      <div class="expense-main">
        <strong>${escapeHtml(expense.category)}</strong>
        <span>${escapeHtml(dateLabel)} · ${escapeHtml(getPaymentMethodLabel(getPaymentBreakdown(expense)))}</span>
        ${paymentInfo}
        <span>${escapeHtml(expense.description || "Nessuna descrizione")}</span>
        ${multiInfo}
        ${multiTotalInfo}
        ${voucherInfo}
        ${analyticsMeta}
      </div>
      <div>
        <div class="amount">${formatCurrency(expense.amount)}</div>
        ${actions}
      </div>
    </div>
    ${editingExpenseId === expense.id ? renderEditExpenseForm(expense) : ""}
  `;
}

function getSelectedExpenseCategorySet() {
  if (Array.isArray(state.selectedExpenseCategories) && state.selectedExpenseCategories.includes("__NONE__")) {
    return new Set();
  }

  const selected = Array.isArray(state.selectedExpenseCategories)
    ? state.selectedExpenseCategories.filter(category => state.categories.includes(category))
    : [];

  if (selected.length === 0 || selected.length === state.categories.length) {
    return null;
  }

  return new Set(selected);
}

function filterBySelectedExpenseCategories(items) {
  const selectedCategorySet = getSelectedExpenseCategorySet();

  if (!selectedCategorySet) {
    return items;
  }

  if (selectedCategorySet.size === 0) {
    return [];
  }

  return items.filter(item => selectedCategorySet.has(item.category));
}

function renderExpenseCategoryFilter() {
  const container = document.getElementById("expenseCategoryFilter");
  if (!container) return;

  const noCategorySelected = Array.isArray(state.selectedExpenseCategories) && state.selectedExpenseCategories.includes("__NONE__");
  const selected = noCategorySelected
    ? []
    : (Array.isArray(state.selectedExpenseCategories)
      ? state.selectedExpenseCategories.filter(category => state.categories.includes(category))
      : []);

  const selectedSet = new Set(selected);
  const isAllSelected = !noCategorySelected && (selected.length === 0 || selected.length === state.categories.length);

  container.innerHTML = state.categories.map(category => `
    <label class="category-filter-pill">
      <input
        type="checkbox"
        value="${escapeAttributeForHtml(category)}"
        ${isAllSelected || selectedSet.has(category) ? "checked" : ""}
        onchange="toggleExpenseCategoryFilter('${escapeAttributeForHtml(category)}', this.checked)"
      />
      <span>${escapeHtml(category)}</span>
    </label>
  `).join("");

  updateExpenseCategoryFilterSummary();
}

function updateExpenseCategoryFilterSummary() {
  const summary = document.getElementById("expenseCategoryFilterSummary");
  if (!summary) return;

  if (Array.isArray(state.selectedExpenseCategories) && state.selectedExpenseCategories.includes("__NONE__")) {
    summary.textContent = "Nessuna";
    return;
  }

  const selected = Array.isArray(state.selectedExpenseCategories)
    ? state.selectedExpenseCategories.filter(category => state.categories.includes(category))
    : [];

  if (selected.length === 0 || selected.length === state.categories.length) {
    summary.textContent = "Tutte";
  } else {
    summary.textContent = `${selected.length} selezionate`;
  }
}

function toggleExpenseCategoryFilter(category, checked) {
  const wasNoneSelected = Array.isArray(state.selectedExpenseCategories) && state.selectedExpenseCategories.includes("__NONE__");
  let selected = wasNoneSelected
    ? []
    : (Array.isArray(state.selectedExpenseCategories)
      ? state.selectedExpenseCategories.filter(item => state.categories.includes(item))
      : []);

  if (wasNoneSelected) {
    selected = checked ? [category] : [];
  } else if (selected.length === 0 || selected.length === state.categories.length) {
    selected = checked ? [...state.categories] : state.categories.filter(item => item !== category);
  } else if (checked) {
    selected = [...new Set([...selected, category])];
  } else {
    selected = selected.filter(item => item !== category);
  }

  state.selectedExpenseCategories = selected.length === 0
    ? ["__NONE__"]
    : (selected.length === state.categories.length ? [] : selected);

  saveState();
  renderExpensesList();
}

function selectAllExpenseCategories() {
  state.selectedExpenseCategories = [];
  saveState();
  renderExpensesList();
}

function resetExpenseCategoryFilterToAll() {
  state.selectedExpenseCategories = [];
  saveState();
}

function selectNoExpenseCategories() {
  state.selectedExpenseCategories = ["__NONE__"];
  saveState();
  renderExpensesList();
}

function getExpenseDescriptionSearchTerm() {
  return String(state.selectedExpenseDescriptionSearch || "").trim().toLowerCase();
}

function filterByExpenseDescriptionSearch(items) {
  const term = getExpenseDescriptionSearchTerm();
  if (!term) return items;

  return items.filter(item => String(item.description || "").toLowerCase().includes(term));
}

function renderExpenseDescriptionSearchFilter() {
  const input = document.getElementById("expenseDescriptionSearchInput");
  if (input) {
    input.value = state.selectedExpenseDescriptionSearch || "";
  }

  updateExpenseDescriptionSearchSummary();
}

function updateExpenseDescriptionSearchSummary() {
  const summary = document.getElementById("expenseDescriptionSearchSummary");
  if (!summary) return;

  const term = String(state.selectedExpenseDescriptionSearch || "").trim();
  summary.textContent = term ? `"${term}"` : "Nessuna ricerca";
}

function applyExpenseDescriptionSearch() {
  const input = document.getElementById("expenseDescriptionSearchInput");
  state.selectedExpenseDescriptionSearch = input ? input.value.trim() : "";
  saveState();
  renderExpensesList();
}

function clearExpenseDescriptionSearch() {
  state.selectedExpenseDescriptionSearch = "";
  saveState();
  renderExpensesList();
}

function renderExpensesList() {
  const select = document.getElementById("expensesMonthSelect");
  const fromInput = document.getElementById("expensesDateFrom");
  const toInput = document.getElementById("expensesDateTo");
  const container = document.getElementById("expensesList");
  const selectedTotal = document.getElementById("selectedExpensesTotal");

  ensureSelectedExpensesMonth();
  renderExpenseCategoryFilter();
  renderExpenseDescriptionSearchFilter();

  const months = getQuickExpenseMonths();

  if (select) {
    select.disabled = months.length === 0;
    select.innerHTML = months
      .map(month => `
        <option value="${month}" ${month === state.selectedExpensesMonth ? "selected" : ""}>
          ${getMonthLabel(month)}
        </option>
      `)
      .join("");

    if (state.selectedExpensesMonth && !isSelectedExpensesRangeEqualToMonth(state.selectedExpensesMonth)) {
      const customOption = document.createElement("option");
      customOption.value = "__custom__";
      customOption.textContent = "Periodo personalizzato";
      customOption.selected = true;
      select.prepend(customOption);
    }
    renderMonthPickerButton(
      "expensesMonthPickerButton",
      state.selectedExpensesMonth && isSelectedExpensesRangeEqualToMonth(state.selectedExpensesMonth) ? state.selectedExpensesMonth : "",
      "Periodo personalizzato"
    );
  }

  if (fromInput) fromInput.value = state.selectedExpensesDateFrom || "";
  if (toInput) toInput.value = state.selectedExpensesDateTo || "";
  updateExpensesPeriodSummary();

  if (!container) return;

  if (state.selectedExpensesDateFrom && state.selectedExpensesDateTo && state.selectedExpensesDateFrom > state.selectedExpensesDateTo) {
    container.innerHTML = `<p class="empty">La data iniziale non può essere successiva alla data finale.</p>`;
    const visibleExpensesTotal = document.getElementById("visibleExpensesTotal");
    if (visibleExpensesTotal) visibleExpensesTotal.textContent = `Totale: ${formatCurrency(0)}`;
    if (selectedTotal) selectedTotal.textContent = formatCurrency(0);
    renderGenericReimbursementsList();
    return;
  }

  const periodLabel = getExpensesPeriodLabel();

  const expenses = filterByExpenseDescriptionSearch(filterBySelectedExpenseCategories(
    getExpensesForDateRange(state.selectedExpensesDateFrom, state.selectedExpensesDateTo)
  // Ordinamento per data e ora di INSERIMENTO: l'ultima spesa registrata
  // appare per prima. A parità (vecchi record senza orario) vale la
  // data di competenza più recente.
  )).sort((a, b) =>
    getExpenseCreatedAtTime(b) - getExpenseCreatedAtTime(a)
    || new Date(b.date) - new Date(a.date)
  );

  const visibleExpensesTotal = document.getElementById("visibleExpensesTotal");
  if (visibleExpensesTotal) {
    visibleExpensesTotal.textContent = `Totale: ${formatCurrency(getTotal(expenses))}`;
  }

  if (selectedTotal) {
    selectedTotal.textContent = formatCurrency(getTotal(expenses));
  }

  if (expenses.length === 0) {
    container.innerHTML = `<p class="empty">Nessuna spesa per il periodo ${periodLabel}.</p>`;
    renderGenericReimbursementsList();
    return;
  }

  container.innerHTML = expenses.map(expense => renderExpenseRow(expense, true)).join("");
  renderGenericReimbursementsList();
}


function renderGenericReimbursementsList() {
  const container = document.getElementById("genericReimbursementsList");
  if (!container) return;

  const periodLabel = getExpensesPeriodLabel();
  const reimbursements = filterByExpenseDescriptionSearch(filterBySelectedExpenseCategories(
    getGenericReimbursementsForDateRange(state.selectedExpensesDateFrom, state.selectedExpensesDateTo)
  )).sort((a, b) =>
    getExpenseCreatedAtTime(b) - getExpenseCreatedAtTime(a)
    || new Date(b.date) - new Date(a.date)
  );

  const visibleReimbursementsTotal = document.getElementById("visibleReimbursementsTotal");
  if (visibleReimbursementsTotal) {
    visibleReimbursementsTotal.textContent = `Totale: ${formatCurrency(getGenericReimbursementTotal(reimbursements))}`;
  }

  if (reimbursements.length === 0) {
    container.innerHTML = `<p class="empty">Nessun rimborso generico per il periodo ${periodLabel}.</p>`;
    return;
  }

  container.innerHTML = reimbursements.map(reimbursement => `
    <div class="reimbursement-row">
      <div>
        <strong>${escapeHtml(reimbursement.category)}</strong><br>
        <span>${reimbursement.date}</span><br>
        <span>${escapeHtml(reimbursement.description || "Rimborso generico")}</span>
      </div>
      <div>
        <div class="amount">${formatCurrency(reimbursement.amount)}</div>
        <div class="expense-actions icon-actions">
          <button class="icon-button" onclick="startEditGenericReimbursement('${reimbursement.id}')" title="Modifica rimborso" aria-label="Modifica rimborso">✏️</button>
          <button class="icon-button danger" onclick="deleteGenericReimbursement('${reimbursement.id}')" title="Elimina rimborso" aria-label="Elimina rimborso">🗑️</button>
        </div>
      </div>
    </div>
    ${editingReimbursementId === reimbursement.id ? renderEditGenericReimbursementForm(reimbursement) : ""}
  `).join("");
}

function renderEditGenericReimbursementForm(reimbursement) {
  const categoryOptions = state.categories
    .map(category => `
      <option value="${escapeHtml(category)}" ${category === reimbursement.category ? "selected" : ""}>
        ${escapeHtml(category)}
      </option>
    `)
    .join("");

  return `
    <form class="edit-expense-form" onsubmit="saveEditedGenericReimbursement(event, '${reimbursement.id}')">
      <h3>Modifica rimborso</h3>

      <label>
        Importo rimborso
        <input id="editReimbursementAmount-${reimbursement.id}" type="number" step="0.01" min="0" value="${Number(reimbursement.amount || 0)}" required />
      </label>

      <label>
        Categoria
        <select id="editReimbursementCategory-${reimbursement.id}" required>
          ${categoryOptions}
        </select>
      </label>

      <label>
        Data
        <input id="editReimbursementDate-${reimbursement.id}" type="date" value="${escapeHtml(reimbursement.date)}" required />
      </label>

      <label>
        Descrizione
        <input id="editReimbursementDescription-${reimbursement.id}" type="text" value="${escapeAttributeForHtml(reimbursement.description || "")}" />
      </label>

      <div class="edit-actions">
        <button type="submit">Salva</button>
        <button type="button" class="secondary" onclick="cancelEditGenericReimbursement()">Annulla</button>
      </div>
    </form>
  `;
}

function startEditGenericReimbursement(id) {
  editingReimbursementId = id;
  editingExpenseId = null;
  renderExpensesList();
}

function cancelEditGenericReimbursement() {
  editingReimbursementId = null;
  renderExpensesList();
}

function saveEditedGenericReimbursement(event, id) {
  event.preventDefault();

  const index = state.reimbursements.findIndex(reimbursement => reimbursement.id === id);
  if (index === -1) {
    alert("Rimborso non trovato.");
    editingReimbursementId = null;
    renderExpensesList();
    return;
  }

  const amount = Number(document.getElementById(`editReimbursementAmount-${id}`).value || 0);
  const category = document.getElementById(`editReimbursementCategory-${id}`).value;
  const date = document.getElementById(`editReimbursementDate-${id}`).value;
  const description = document.getElementById(`editReimbursementDescription-${id}`).value.trim();

  if (!Number.isFinite(amount) || amount <= 0) {
    alert("Inserisci un importo rimborso maggiore di zero.");
    return;
  }

  if (!date) {
    alert("Inserisci una data valida.");
    return;
  }

  state.reimbursements[index] = {
    ...state.reimbursements[index],
    amount: roundToTwoDecimals(amount),
    category,
    date,
    month: getMonthFromDate(date),
    description
  };

  editingReimbursementId = null;
  saveState();
  renderAll();
}

function deleteGenericReimbursement(id) {
  const confirmed = confirm("Vuoi eliminare questo rimborso?");
  if (!confirmed) return;

  state.reimbursements = state.reimbursements.filter(reimbursement => reimbursement.id !== id);
  editingReimbursementId = null;
  saveState();
  renderAll();
}


function renderReport() {
  ensureSelectedReportMonth();
  const selectedReportMonth = state.selectedReportMonth || getCurrentMonth();
  renderSavingsOpportunityReport(selectedReportMonth);
  renderCategoryTrendPanel(selectedReportMonth);
  renderMultiReport();
}

function getSavingPotentialRate(expense) {
  const level = normalizeExpenseAnalytics(expense).savingPotential;
  if (level === "Sì") return 0.5;
  if (level === "Parzialmente") return 0.2;
  return 0;
}

function getAnalysisRows(expenses = state.expenses) {
  return expenses.map(expense => {
    const analytics = normalizeExpenseAnalytics(expense);
    const amount = roundToTwoDecimals(Number(expense.amount || 0));
    return {
      id: expense.id,
      date: expense.date,
      paidDate: expense.paidDate || expense.date,
      month: expense.month || getMonthFromDate(expense.date),
      category: expense.category,
      amount,
      budgetAmount: getBudgetRelevantAmount(expense),
      voucherAmount: getVoucherAmount(expense),
      paymentMethod: getPaymentMethodLabel(getPaymentBreakdown(expense)),
      description: expense.description || "",
      type: expense.type || "single",
      merchant: analytics.merchant,
      needType: analytics.needType,
      recurrenceType: analytics.recurrenceType,
      savingPotential: analytics.savingPotential,
      tags: analytics.tags,
      estimatedSaving: roundToTwoDecimals(getBudgetRelevantAmount(expense) * getSavingPotentialRate(expense))
    };
  });
}

function sumAnalysisBy(rows, key) {
  return rows.reduce((totals, row) => {
    const value = row[key] || "Non indicato";
    if (!totals[value]) {
      totals[value] = { count: 0, amount: 0, estimatedSaving: 0 };
    }
    totals[value].count += 1;
    totals[value].amount = roundToTwoDecimals(totals[value].amount + Number(row.budgetAmount || row.amount || 0));
    totals[value].estimatedSaving = roundToTwoDecimals(totals[value].estimatedSaving + Number(row.estimatedSaving || 0));
    return totals;
  }, {});
}

function createAnalyticsSnapshot() {
  const rows = getAnalysisRows();
  const byMonth = rows.reduce((totals, row) => {
    if (!totals[row.month]) totals[row.month] = { amount: 0, estimatedSaving: 0, count: 0 };
    totals[row.month].amount = roundToTwoDecimals(totals[row.month].amount + Number(row.budgetAmount || row.amount || 0));
    totals[row.month].estimatedSaving = roundToTwoDecimals(totals[row.month].estimatedSaving + Number(row.estimatedSaving || 0));
    totals[row.month].count += 1;
    return totals;
  }, {});

  return {
    generatedAt: new Date().toISOString(),
    rows,
    summaries: {
      byMonth,
      byCategory: sumAnalysisBy(rows, "category"),
      byMerchant: sumAnalysisBy(rows, "merchant"),
      byNeedType: sumAnalysisBy(rows, "needType"),
      byRecurrenceType: sumAnalysisBy(rows, "recurrenceType"),
      bySavingPotential: sumAnalysisBy(rows, "savingPotential")
    },
    strategyInputs: {
      thresholds: state.thresholds,
      categorySettings: state.categorySettings
    }
  };
}

function renderSavingsOpportunityReport(referenceMonth = state.selectedReportMonth || getCurrentMonth()) {
  const container = document.getElementById("savingsOpportunityReport");
  if (!container) return;

  const expenses = getMonthlyExpenses(referenceMonth);
  if (expenses.length === 0) {
    container.innerHTML = `<p class="empty">Nessuna spesa da analizzare per ${escapeHtml(getMonthLabel(referenceMonth))}.</p>`;
    return;
  }

  const rows = getAnalysisRows(expenses);
  const findings = [];

  // 1) Spese che TU hai marcato come rimandabili o superflue: il segnale
  // più affidabile, perché è il tuo giudizio al momento dell'inserimento.
  const superfluous = rows
    .filter(row => ["Superflua", "Rimandabile"].includes(row.needType))
    .sort((a, b) => Number(b.budgetAmount || 0) - Number(a.budgetAmount || 0));
  const superfluousTotal = roundToTwoDecimals(superfluous.reduce((s, r) => s + Number(r.budgetAmount || 0), 0));
  if (superfluous.length) {
    findings.push({
      amount: superfluousTotal,
      title: "Spese che avevi marcato come rimandabili o superflue",
      detail: `${superfluous.length} spese · ${superfluous.slice(0, 3).map(r => `${escapeHtml(r.description || r.category)} ${formatCurrency(r.budgetAmount)}`).join(" · ")}`,
      action: "È il risparmio più immediato: sono spese che tu stesso avevi giudicato non necessarie."
    });
  }

  // 2) Eccedenza oltre le soglie di categoria che hai impostato.
  const overCategories = state.categories.map(category => {
    const spent = roundToTwoDecimals(rows
      .filter(row => row.category === category)
      .reduce((sum, row) => sum + Number(row.budgetAmount || 0), 0));
    const limit = Number(state.thresholds.categoryLimits[category] || 0);
    return { category, spent, limit, over: limit > 0 ? roundToTwoDecimals(spent - limit) : 0 };
  }).filter(item => item.over > 0).sort((a, b) => b.over - a.over);
  const overTotal = roundToTwoDecimals(overCategories.reduce((s, i) => s + i.over, 0));
  if (overCategories.length) {
    findings.push({
      amount: overTotal,
      title: "Sforamento delle soglie di categoria",
      detail: overCategories.slice(0, 4).map(i => `${escapeHtml(i.category)} +${formatCurrency(i.over)} (su ${formatCurrency(i.limit)})`).join(" · "),
      action: "Rientrare nelle soglie che hai impostato libererebbe questa cifra."
    });
  }

  // 3) Categorie molto sopra la loro media storica in questo mese:
  // l'anomalia indica spesa occasionale comprimibile.
  const historyMonths = [...new Set(state.expenses.map(e => e.month).filter(m => m && m < referenceMonth))].sort().slice(-6);
  const aboveAverage = historyMonths.length >= 2 ? state.categories.map(category => {
    const spent = getMonthGrossTotal(referenceMonth, category);
    const reference = pacingReference(historyMonths.map(m => getMonthGrossTotal(m, category)));
    return { category, spent, reference: roundToTwoDecimals(reference), excess: roundToTwoDecimals(spent - reference) };
  }).filter(i => i.reference >= 20 && i.excess >= 15 && i.spent > i.reference * 1.25)
    .sort((a, b) => b.excess - a.excess) : [];
  const aboveTotal = roundToTwoDecimals(aboveAverage.reduce((s, i) => s + i.excess, 0));
  if (aboveAverage.length) {
    findings.push({
      amount: aboveTotal,
      title: "Categorie sopra la loro abitudine",
      detail: aboveAverage.slice(0, 4).map(i => `${escapeHtml(i.category)} ${formatCurrency(i.spent)} vs ${formatCurrency(i.reference)} abituali`).join(" · "),
      action: "Tornare al livello abituale di questi mesi vale la differenza indicata."
    });
  }

  // 4) Micro-spese ripetute: singolarmente trascurabili, in totale no.
  const smallRepeated = {};
  rows.filter(row => Number(row.budgetAmount || 0) > 0 && Number(row.budgetAmount || 0) <= 10)
    .forEach(row => {
      const key = row.category;
      smallRepeated[key] = smallRepeated[key] || { count: 0, amount: 0 };
      smallRepeated[key].count += 1;
      smallRepeated[key].amount = roundToTwoDecimals(smallRepeated[key].amount + Number(row.budgetAmount || 0));
    });
  const microTop = Object.entries(smallRepeated)
    .filter(([, v]) => v.count >= 5)
    .sort((a, b) => b[1].amount - a[1].amount)
    .slice(0, 3);
  const microTotal = roundToTwoDecimals(microTop.reduce((s, [, v]) => s + v.amount, 0));
  if (microTop.length) {
    findings.push({
      amount: microTotal,
      title: "Piccole spese ripetute (sotto 10 €)",
      detail: microTop.map(([cat, v]) => `${escapeHtml(cat)}: ${v.count} volte per ${formatCurrency(v.amount)}`).join(" · "),
      action: "Poco alla volta, ma sommate pesano: qui basta ridurre la frequenza, non rinunciare."
    });
  }

  findings.sort((a, b) => b.amount - a.amount);
  const headline = roundToTwoDecimals(Math.max(superfluousTotal, overTotal, aboveTotal));

  // Spese del mese ancora senza classificazione: invito a completarle,
  // perché migliorano proprio l'analisi qui sopra.
  const unclassified = expenses.filter(e => !e.needType || e.needType === "Non indicato").length;

  container.innerHTML = `
    <div class="multi-report-summary">
      <div class="multi-summary-item">
        <span>Mese analizzato</span>
        <strong>${escapeHtml(getMonthLabel(referenceMonth))}</strong>
      </div>
      <div class="multi-summary-item">
        <span>Risparmio realistico</span>
        <strong>${formatCurrency(headline)}</strong>
      </div>
      <div class="multi-summary-item">
        <span>Spese analizzate</span>
        <strong>${expenses.length}</strong>
      </div>
    </div>

    ${findings.length ? `
      <div class="savings-findings">
        ${findings.map(f => `
          <div class="savings-finding">
            <div class="finding-head">
              <strong>${f.title}</strong>
              <span class="finding-amount">${formatCurrency(f.amount)}</span>
            </div>
            <div class="finding-detail">${f.detail}</div>
            <div class="finding-action">${escapeHtml(f.action)}</div>
          </div>
        `).join("")}
      </div>
    ` : `<p class="empty">Nessuna area di risparmio evidente in questo mese: spese in linea con soglie e abitudini.</p>`}

    ${unclassified > 0 ? `
      <div class="savings-hint-box">
        ${unclassified} spese di questo mese non hanno il tipo (Necessaria/Utile/Rimandabile/Superflua).
        <button type="button" class="secondary small" onclick="openReclassifyModal('${escapeAttribute(referenceMonth)}')">Classificale ora</button>
      </div>` : ""}
  `;
}


// ---------------------------------------------------------------------------
// Riclassifica rapida: assegna il tipo (Necessaria/Utile/Rimandabile/
// Superflua) alle spese che ne sono prive, una alla volta. Alimenta le
// analisi di risparmio, che si basano proprio su questa classificazione.
// ---------------------------------------------------------------------------

let reclassifyMonth = null;

function getUnclassifiedExpenses(month) {
  return getMonthlyExpenses(month)
    .filter(e => !e.needType || e.needType === "Non indicato")
    .sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0));
}

function openReclassifyModal(month) {
  reclassifyMonth = month || getCurrentMonth();
  renderReclassifyModal();
  document.getElementById("reclassifyModal")?.classList.remove("hidden");
}
window.openReclassifyModal = openReclassifyModal;

function closeReclassifyModal() {
  document.getElementById("reclassifyModal")?.classList.add("hidden");
  reclassifyMonth = null;
  renderAll();
}

function renderReclassifyModal() {
  const body = document.getElementById("reclassifyBody");
  const progress = document.getElementById("reclassifyProgress");
  if (!body || !reclassifyMonth) return;

  const pending = getUnclassifiedExpenses(reclassifyMonth);
  const total = getMonthlyExpenses(reclassifyMonth).length;

  if (!pending.length) {
    progress.textContent = "";
    body.innerHTML = `<p class="empty">Tutte le spese di ${escapeHtml(getMonthLabel(reclassifyMonth))} sono classificate. Le analisi di risparmio ora sono complete.</p>`;
    return;
  }

  const expense = pending[0];
  progress.textContent = `${total - pending.length + 1} di ${total} · ${pending.length} da classificare`;
  body.innerHTML = `
    <div class="reclassify-expense">
      <strong>${formatCurrency(Number(expense.amount || 0))}</strong>
      <span>${escapeHtml(expense.description || "(senza descrizione)")}</span>
      <span class="reclassify-meta">${escapeHtml(expense.category)} · ${escapeHtml(expense.date || "")}</span>
    </div>
    <div class="reclassify-buttons">
      ${["Necessaria", "Utile", "Rimandabile", "Superflua"].map(type => `
        <button type="button" class="reclassify-option reclassify-${type.toLowerCase()}" data-reclassify="${escapeAttributeForHtml(type)}" data-expense="${escapeAttributeForHtml(String(expense.id))}">${type}</button>
      `).join("")}
    </div>
    <button type="button" class="secondary small reclassify-skip" data-reclassify="__skip__" data-expense="${escapeAttributeForHtml(String(expense.id))}">Salta questa</button>
  `;
}

let reclassifySkipped = new Set();

function handleReclassifyClick(event) {
  const button = event.target.closest("[data-reclassify]");
  if (!button) return;
  const type = button.dataset.reclassify;
  const expenseId = button.dataset.expense;

  if (type === "__skip__") {
    // Salta: sposta la spesa in fondo alla coda per questa sessione.
    const expense = state.expenses.find(e => String(e.id) === expenseId);
    if (expense) {
      expense.needType = "Non indicato";
      reclassifySkipped.add(expenseId);
    }
    const pending = getUnclassifiedExpenses(reclassifyMonth).filter(e => !reclassifySkipped.has(String(e.id)));
    if (!pending.length) {
      document.getElementById("reclassifyBody").innerHTML = `<p class="empty">Non ci sono altre spese da classificare in questa sessione.</p>`;
      document.getElementById("reclassifyProgress").textContent = "";
      return;
    }
    renderReclassifySpecific(pending[0]);
    return;
  }

  const expense = state.expenses.find(e => String(e.id) === expenseId);
  if (expense) {
    expense.needType = type;
    saveState();
  }
  const pending = getUnclassifiedExpenses(reclassifyMonth).filter(e => !reclassifySkipped.has(String(e.id)));
  if (!pending.length) {
    renderReclassifyModal();
    return;
  }
  renderReclassifySpecific(pending[0]);
}

// Mostra una spesa specifica (usata dopo un salto, per non ripescare
// sempre la stessa in cima alla lista).
function renderReclassifySpecific(expense) {
  const body = document.getElementById("reclassifyBody");
  const progress = document.getElementById("reclassifyProgress");
  if (!body || !expense) return;
  const pending = getUnclassifiedExpenses(reclassifyMonth).filter(e => !reclassifySkipped.has(String(e.id)));
  const total = getMonthlyExpenses(reclassifyMonth).length;
  progress.textContent = `${total - pending.length + 1} di ${total} · ${pending.length} da classificare`;
  body.innerHTML = `
    <div class="reclassify-expense">
      <strong>${formatCurrency(Number(expense.amount || 0))}</strong>
      <span>${escapeHtml(expense.description || "(senza descrizione)")}</span>
      <span class="reclassify-meta">${escapeHtml(expense.category)} · ${escapeHtml(expense.date || "")}</span>
    </div>
    <div class="reclassify-buttons">
      ${["Necessaria", "Utile", "Rimandabile", "Superflua"].map(type => `
        <button type="button" class="reclassify-option reclassify-${type.toLowerCase()}" data-reclassify="${escapeAttributeForHtml(type)}" data-expense="${escapeAttributeForHtml(String(expense.id))}">${type}</button>
      `).join("")}
    </div>
    <button type="button" class="secondary small reclassify-skip" data-reclassify="__skip__" data-expense="${escapeAttributeForHtml(String(expense.id))}">Salta questa</button>
  `;
}

function getSelectedCategoryTrend() {
  const select = document.getElementById("categoryTrendSelect");
  const selected = select?.value || state.categories[0] || "";
  return state.categories.includes(selected) ? selected : (state.categories[0] || "");
}

function renderCategoryTrendPanel(referenceMonth = state.selectedReportMonth || getCurrentMonth()) {
  const select = document.getElementById("categoryTrendSelect");
  const summary = document.getElementById("categoryTrendSummary");
  const canvas = document.getElementById("categoryTrendChart");
  if (!select || !summary || !canvas) return;

  const currentValue = getSelectedCategoryTrend();
  select.innerHTML = state.categories
    .map(category => `<option value="${escapeAttributeForHtml(category)}" ${category === currentValue ? "selected" : ""}>${escapeHtml(category)}</option>`)
    .join("");

  const category = getSelectedCategoryTrend();
  if (!category) {
    summary.innerHTML = `<p class="empty">Aggiungi almeno una categoria per visualizzare l'andamento.</p>`;
    return;
  }

  const months = getMonthRangeAround(referenceMonth || getCurrentMonth(), 11, 0);
  const data = months.map(month => {
    const expenses = getMonthlyExpenses(month);
    const reimbursements = getGenericReimbursementsForMonth(month);
    const totals = getNetBudgetTotalsByCategory(expenses, reimbursements);
    return {
      month,
      amount: roundToTwoDecimals(Number(totals[category] || 0))
    };
  });

  const total = roundToTwoDecimals(data.reduce((sum, item) => sum + item.amount, 0));
  const average = roundToTwoDecimals(total / data.length);
  const peak = data.reduce((highest, item) => item.amount > highest.amount ? item : highest, data[0]);

  summary.innerHTML = `
    <div class="multi-summary-item">
      <span>Categoria</span>
      <strong>${escapeHtml(category)}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Totale 12 mesi</span>
      <strong>${formatCurrency(total)}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Media mensile</span>
      <strong>${formatCurrency(average)}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Mese più alto</span>
      <strong>${escapeHtml(getMonthLabel(peak.month))} · ${formatCurrency(peak.amount)}</strong>
    </div>
  `;

  drawCategoryTrendChart(data, category);
}

function drawCategoryTrendChart(data, category) {
  const canvas = document.getElementById("categoryTrendChart");
  if (!canvas) return;

  const ctx = canvas.getContext("2d");
  const wrapper = canvas.parentElement;
  const availableWidth = wrapper ? Math.max(280, wrapper.clientWidth - 20) : 760;
  const isNarrow = availableWidth < 560;
  const perPoint = isNarrow ? 52 : 68;
  const idealWidth = data.length * perPoint + (isNarrow ? 90 : 120);
  const cssWidth = idealWidth <= availableWidth ? availableWidth : idealWidth;
  const cssHeight = isNarrow ? 300 : 360;
  const pixelRatio = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.round(cssWidth * pixelRatio);
  canvas.height = Math.round(cssHeight * pixelRatio);
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  const width = cssWidth;
  const height = cssHeight;
  const padding = isNarrow
    ? { top: 46, right: 14, bottom: 62, left: 56 }
    : { top: 54, right: 28, bottom: 70, left: 82 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const maxValue = Math.max(...data.map(item => item.amount), Number(state.thresholds.categoryLimits[category] || 0), 1);
  const roughStep = maxValue / 4;
  const stepBase = Math.pow(10, Math.floor(Math.log10(roughStep || 1)));
  const step = Math.ceil(roughStep / stepBase) * stepBase;
  const niceMax = Math.max(step, Math.ceil(maxValue / step) * step);

  function yScale(value) {
    return padding.top + chartHeight - (value / niceMax) * chartHeight;
  }

  function shortCurrency(value) {
    if (value >= 1000) return `${Math.round(value / 100) / 10}k €`.replace(".", ",");
    return `${Math.round(value)} €`;
  }

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#dbe3ee";
  ctx.fillStyle = "#64748b";
  ctx.lineWidth = 1;
  ctx.font = "600 12px system-ui";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (let i = 0; i <= 4; i++) {
    const value = step * i;
    const y = yScale(value);
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
    ctx.fillText(shortCurrency(value), padding.left - 12, y);
  }

  const limit = Number(state.thresholds.categoryLimits[category] || 0);
  if (limit > 0 && limit <= niceMax) {
    const y = yScale(limit);
    ctx.save();
    ctx.setLineDash([7, 7]);
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#991b1b";
    ctx.font = "700 12px system-ui";
    ctx.textAlign = "left";
    ctx.fillText(`Soglia ${shortCurrency(limit)}`, padding.left + 8, y - 8);
  }

  const pointGap = chartWidth / Math.max(data.length - 1, 1);
  const points = data.map((item, index) => ({
    x: padding.left + index * pointGap,
    y: yScale(item.amount),
    ...item
  }));

  ctx.strokeStyle = "#0f766e";
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.stroke();

  points.forEach(point => {
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#0f766e";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (point.amount > 0) {
      ctx.fillStyle = "#0f172a";
      ctx.font = "700 11px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(shortCurrency(point.amount), point.x, point.y - 9);
    }

    ctx.fillStyle = "#334155";
    ctx.font = "700 11px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(`${point.month.slice(5, 7)}/${point.month.slice(2, 4)}`, point.x, height - padding.bottom + 20);
  });

  ctx.fillStyle = "#0f172a";
  ctx.font = "800 17px system-ui";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(`Andamento ${category}`, padding.left, 16);
  ctx.fillStyle = "#64748b";
  ctx.font = "600 12px system-ui";
  ctx.fillText("Ultimi 12 mesi rispetto al mese selezionato", padding.left, 40);
}

function selectCategoryTrend(category) {
  const select = document.getElementById("categoryTrendSelect");
  if (select && state.categories.includes(category)) {
    select.value = category;
  }
  renderCategoryTrendPanel(state.selectedReportMonth || getCurrentMonth());
}

window.selectCategoryTrend = selectCategoryTrend;

function openExpensesForReportCategory(month, category) {
  if (!month || !category) return;

  state.selectedExpensesMonth = month;
  state.selectedExpensesDateFrom = getMonthStartDate(month);
  state.selectedExpensesDateTo = getMonthEndDate(month);
  state.selectedExpenseCategories = [category];
  state.selectedExpenseDescriptionSearch = "";
  saveState();
  showView("expensesView", { preserveExpenseFilters: true });
}

window.openExpensesForReportCategory = openExpensesForReportCategory;

function getCategoryColor(index) {
  const colors = [
    "#2563eb", "#0f766e", "#f97316", "#7c3aed",
    "#0891b2", "#ca8a04", "#475569", "#be185d",
    "#16a34a", "#9333ea", "#ea580c", "#0d9488",
    "#4338ca", "#c2410c", "#059669", "#a21caf",
    "#65a30d", "#1d4ed8", "#b45309", "#334155"
  ];
  return colors[index % colors.length];
}

function getSelectedMultiReportCategories() {
  if (Array.isArray(state.selectedMultiReportCategories) && state.selectedMultiReportCategories.includes("__NONE__")) {
    return [];
  }

  const selected = Array.isArray(state.selectedMultiReportCategories)
    ? state.selectedMultiReportCategories.filter(category => state.categories.includes(category))
    : [];

  if (selected.length === 0 || selected.length === state.categories.length) {
    return [...state.categories];
  }

  return selected;
}

function renderMultiReportCategoryFilter() {
  const container = document.getElementById("multiReportCategoryFilter");
  if (!container) return;

  const noCategorySelected = Array.isArray(state.selectedMultiReportCategories) && state.selectedMultiReportCategories.includes("__NONE__");
  const selected = noCategorySelected
    ? []
    : (Array.isArray(state.selectedMultiReportCategories)
      ? state.selectedMultiReportCategories.filter(category => state.categories.includes(category))
      : []);

  const selectedSet = new Set(selected);
  const isAllSelected = !noCategorySelected && (selected.length === 0 || selected.length === state.categories.length);

  container.innerHTML = state.categories.map(category => `
    <label class="category-filter-pill">
      <input
        type="checkbox"
        value="${escapeAttributeForHtml(category)}"
        ${isAllSelected || selectedSet.has(category) ? "checked" : ""}
        onchange="toggleMultiReportCategoryFilter('${escapeAttributeForHtml(category)}', this.checked)"
      />
      <span>${escapeHtml(category)}</span>
    </label>
  `).join("");

  updateMultiReportCategoryFilterSummary();
}

function updateMultiReportCategoryFilterSummary() {
  const summary = document.getElementById("multiReportCategoryFilterSummary");
  if (!summary) return;

  if (Array.isArray(state.selectedMultiReportCategories) && state.selectedMultiReportCategories.includes("__NONE__")) {
    summary.textContent = "Nessuna";
    return;
  }

  const selected = Array.isArray(state.selectedMultiReportCategories)
    ? state.selectedMultiReportCategories.filter(category => state.categories.includes(category))
    : [];

  if (selected.length === 0 || selected.length === state.categories.length) {
    summary.textContent = "Tutte";
  } else {
    summary.textContent = `${selected.length} selezionate`;
  }
}

function toggleMultiReportCategoryFilter(category, checked) {
  const wasNoneSelected = Array.isArray(state.selectedMultiReportCategories) && state.selectedMultiReportCategories.includes("__NONE__");
  let selected = wasNoneSelected
    ? []
    : (Array.isArray(state.selectedMultiReportCategories)
      ? state.selectedMultiReportCategories.filter(item => state.categories.includes(item))
      : []);

  if (wasNoneSelected) {
    selected = checked ? [category] : [];
  } else if (selected.length === 0 || selected.length === state.categories.length) {
    selected = checked ? [...state.categories] : state.categories.filter(item => item !== category);
  } else if (checked) {
    selected = [...new Set([...selected, category])];
  } else {
    selected = selected.filter(item => item !== category);
  }

  state.selectedMultiReportCategories = selected.length === 0
    ? ["__NONE__"]
    : (selected.length === state.categories.length ? [] : selected);

  saveState();
  renderMultiReport();
}

function selectAllMultiReportCategories() {
  state.selectedMultiReportCategories = [];
  saveState();
  renderMultiReport();
}

function selectNoMultiReportCategories() {
  state.selectedMultiReportCategories = ["__NONE__"];
  saveState();
  renderMultiReport();
}

function resetMultiReportCategoryFilterToAll() {
  state.selectedMultiReportCategories = [];
  saveState();
}

function getMultiReportData() {
  const referenceMonth = state.selectedMultiReportReferenceMonth || getCurrentMonth();
  const monthsBefore = Number(state.selectedMultiReportMonthsBefore || 0);
  const monthsAfter = Number(state.selectedMultiReportMonthsAfter || 0);
  const months = getMonthRangeAround(referenceMonth, monthsBefore, monthsAfter);
  const selectedCategories = getSelectedMultiReportCategories();

  return months.map(month => {
    const expenses = getMonthlyExpenses(month);
    const genericReimbursements = getGenericReimbursementsForMonth(month);
    const totalsByCategory = getNetBudgetTotalsByCategory(expenses, genericReimbursements);
    const grossTotalsByCategory = getTotalsByCategory(expenses);
    const voucherTotalsByCategory = getVoucherTotalsByCategory(expenses);
    const genericReimbursementTotalsByCategory = getGenericReimbursementTotalsByCategory(genericReimbursements);
    const total = roundToTwoDecimals(selectedCategories.reduce((sum, category) => {
      return sum + Number(totalsByCategory[category] || 0);
    }, 0));
    const grossTotal = getTotal(expenses);
    const voucherTotal = getVoucherTotal(expenses);
    const genericReimbursementTotal = getGenericReimbursementTotal(genericReimbursements);
    return { month, total, grossTotal, voucherTotal, genericReimbursementTotal, totalsByCategory, grossTotalsByCategory, voucherTotalsByCategory, genericReimbursementTotalsByCategory };
  });
}

// Metrica attualmente impilata nel grafico/tabella: netto, lordo o voucher.
function getMultiReportMetricKey() {
  const metric = state.selectedMultiReportMetric;
  if (metric === "gross") return "grossTotalsByCategory";
  if (metric === "voucher") return "voucherTotalsByCategory";
  return "totalsByCategory";
}

function getMultiReportMetricLabel() {
  const metric = state.selectedMultiReportMetric;
  if (metric === "gross") {
    return state.multiReportExcludeVoucher ? "Totale registrato senza voucher" : "Totale registrato";
  }
  if (metric === "voucher") return "Voucher";
  return "Budget netto (già senza voucher)";
}

// Quota pagata con voucher per categoria nel mese.
function getCategoryVoucherValue(item, category) {
  return Number((item.voucherTotalsByCategory || {})[category] || 0);
}

// Il "Budget netto" esclude già i voucher per costruzione; l'opzione
// "escludi voucher" agisce quindi sul "Totale registrato", che invece
// li comprende.
function metricIncludesVoucher() {
  return state.selectedMultiReportMetric === "gross";
}

function getCategoryValueForMetric(item, category) {
  const value = Number(item[getMultiReportMetricKey()][category] || 0);
  if (state.multiReportExcludeVoucher && metricIncludesVoucher()) {
    return roundToTwoDecimals(Math.max(0, value - getCategoryVoucherValue(item, category)));
  }
  return value;
}

// Formattazione con la quota senza voucher tra parentesi, mostrata solo
// quando esiste davvero una quota voucher e la metrica la comprende.
function formatValueWithVoucher(item, category, value) {
  const voucher = getCategoryVoucherValue(item, category);
  if (voucher <= 0 || !metricIncludesVoucher() || state.multiReportExcludeVoucher) {
    return formatCurrency(value);
  }
  const withoutVoucher = roundToTwoDecimals(Math.max(0, value - voucher));
  return `${formatCurrency(value)} <span class="voucher-net">(${formatCurrency(withoutVoucher)})</span>`;
}

function formatMonthTotalWithVoucher(item, selectedCategories, total) {
  const voucher = roundToTwoDecimals(selectedCategories
    .reduce((sum, category) => sum + getCategoryVoucherValue(item, category), 0));
  if (voucher <= 0 || !metricIncludesVoucher() || state.multiReportExcludeVoucher) {
    return formatCurrency(total);
  }
  return `${formatCurrency(total)} <span class="voucher-net">(${formatCurrency(roundToTwoDecimals(Math.max(0, total - voucher)))})</span>`;
}

function getMonthTotalForMetric(item, selectedCategories) {
  return roundToTwoDecimals(
    selectedCategories.reduce((sum, category) => sum + getCategoryValueForMetric(item, category), 0)
  );
}

// Media di una categoria sul periodo mostrato, usata per la variazione %.
function getCategoryAverage(data, category) {
  if (!data.length) return 0;
  const sum = data.reduce((acc, item) => acc + getCategoryValueForMetric(item, category), 0);
  return sum / data.length;
}

// Stima di fine mese per il mese in corso, in base al ritmo di spesa
// (importo giornaliero medio finora, proiettato sui giorni totali del mese).
function getCurrentMonthProjection(spentSoFar, month) {
  if (month !== getCurrentMonth()) return null;

  const [year, monthNumber] = month.split("-").map(Number);
  const now = new Date();
  const daysInMonth = new Date(year, monthNumber, 0).getDate();
  const dayOfMonth = now.getDate();

  if (dayOfMonth >= daysInMonth || dayOfMonth <= 0 || spentSoFar <= 0) return null;

  const projected = roundToTwoDecimals((spentSoFar / dayOfMonth) * daysInMonth);
  return { projected, dayOfMonth, daysInMonth };
}

function renderMultiReportRangeSelectors() {
  const beforeSelect = document.getElementById("multiReportMonthsBefore");
  const afterSelect = document.getElementById("multiReportMonthsAfter");

  if (!beforeSelect || !afterSelect) return;

  const options = Array.from({ length: 13 }, (_, index) => {
    return `<option value="${index}">${index}</option>`;
  }).join("");

  beforeSelect.innerHTML = options;
  afterSelect.innerHTML = options;

  beforeSelect.value = String(Number(state.selectedMultiReportMonthsBefore || 0));
  afterSelect.value = String(Number(state.selectedMultiReportMonthsAfter || 0));
}

function setMultiReportPreset(months) {
  state.selectedMultiReportReferenceMonth = getCurrentMonth();
  state.selectedMultiReportMonthsBefore = Math.max(0, months - 1);
  state.selectedMultiReportMonthsAfter = 0;
  saveState();
  renderMultiReport();
}

function getActiveMultiReportPreset() {
  const isCurrentReference = (state.selectedMultiReportReferenceMonth || getCurrentMonth()) === getCurrentMonth();
  const after = Number(state.selectedMultiReportMonthsAfter || 0);
  const before = Number(state.selectedMultiReportMonthsBefore || 0);
  if (!isCurrentReference || after !== 0) return null;
  if (before === 2) return 3;
  if (before === 5) return 6;
  if (before === 11) return 12;
  if (before === 0) return 1; // "Mese corrente"
  return null;
}

function renderMultiReportPresets() {
  const active = getActiveMultiReportPreset();
  document.querySelectorAll("[data-report-preset]").forEach(button => {
    const value = Number(button.dataset.reportPreset);
    button.classList.toggle("preset-active", active === value);
  });
  const currentButton = document.getElementById("multiReportCurrentButton");
  if (currentButton) currentButton.classList.toggle("preset-active", active === 1);
}

function renderMultiReportOptionsSummary(data) {
  const summary = document.getElementById("multiReportOptionsSummary");
  if (!summary) return;

  const period = !data.length
    ? ""
    : (data.length === 1
      ? getMonthLabel(data[0].month)
      : `${getMonthLabel(data[0].month)} – ${getMonthLabel(data[data.length - 1].month)}`);
  const parts = [period, getMultiReportMetricLabel()];
  if (state.multiReportPercentageView) parts.push("%");
  if (state.multiReportExcludeVoucher && metricIncludesVoucher()) parts.push("no voucher");
  summary.textContent = parts.filter(Boolean).join(" · ");
}

function renderMultiReport() {
  syncTotalLimitWithCategories();

  const input = document.getElementById("multiReportReferenceMonth");
  if (!input) return;

  if (!state.selectedMultiReportReferenceMonth) {
    state.selectedMultiReportReferenceMonth = getCurrentMonth();
  }

  input.value = state.selectedMultiReportReferenceMonth;
  renderMonthPickerButton("multiReportReferenceMonthButton", state.selectedMultiReportReferenceMonth);
  renderMultiReportRangeSelectors();
  renderMultiReportCategoryFilter();

  const metricSelect = document.getElementById("multiReportMetricSelect");
  if (metricSelect) metricSelect.value = state.selectedMultiReportMetric || "net";
  const percentageToggle = document.getElementById("multiReportPercentageToggle");
  if (percentageToggle) percentageToggle.checked = Boolean(state.multiReportPercentageView);
  const voucherToggle = document.getElementById("multiReportExcludeVoucherToggle");
  if (voucherToggle) {
    voucherToggle.checked = Boolean(state.multiReportExcludeVoucher);
    // Sul "Budget netto" i voucher sono già esclusi: l'opzione non si applica.
    voucherToggle.disabled = !metricIncludesVoucher();
    const wrapper = voucherToggle.closest("label");
    if (wrapper) wrapper.classList.toggle("toggle-disabled", voucherToggle.disabled);
  }

  const data = getMultiReportData();
  lastMultiReportData = data;
  lastMultiReportSelectedCategories = getSelectedMultiReportCategories();
  renderMultiReportPresets();
  renderMultiReportOptionsSummary(data);
  renderMultiReportSummary(data);
  renderMultiReportProjection(data);
  drawMultiReportChart(data);

  // Ripristina il pannello di dettaglio se il mese è ancora nel periodo,
  // altrimenti chiudilo (es. dopo un cambio di intervallo).
  const restoredItem = currentDetailMonth
    ? data.find(entry => entry.month === currentDetailMonth) || null
    : null;
  renderMultiReportMonthDetail(
    restoredItem,
    lastMultiReportSelectedCategories,
    restoredItem ? currentDetailFocusCategory : null
  );

  renderMultiReportLegend();
  renderMultiReportTable(data);
}

function renderMultiReportProjection(data) {
  const container = document.getElementById("multiReportProjection");
  if (!container) return;

  const selectedCategories = getSelectedMultiReportCategories();
  const currentMonthItem = data.find(item => item.month === getCurrentMonth());

  if (!currentMonthItem) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  const spentSoFar = getMonthTotalForMetric(currentMonthItem, selectedCategories);
  const projection = getCurrentMonthProjection(spentSoFar, getCurrentMonth());

  if (!projection) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  const totalLimit = Number(state.thresholds.totalLimit || 0);
  const willExceed = totalLimit > 0 && projection.projected > totalLimit;

  container.classList.remove("hidden");
  container.innerHTML = `
    <strong>Proiezione ${escapeHtml(getMonthLabel(getCurrentMonth()))}:</strong>
    a questo ritmo (${formatCurrency(spentSoFar)} in ${projection.dayOfMonth} giorni)
    arriverai a circa <strong>${formatCurrency(projection.projected)}</strong> a fine mese.
    ${totalLimit > 0 ? (willExceed
      ? `<span class="projection-warning">Oltre la soglia di ${formatCurrency(totalLimit)}.</span>`
      : `<span class="projection-ok">Entro la soglia di ${formatCurrency(totalLimit)}.</span>`) : ""}
  `;
}

function renderMultiReportSummary(data) {
  const container = document.getElementById("multiReportSummary");
  if (!container) return;

  if (!Array.isArray(data) || data.length === 0) {
    container.innerHTML = "";
    return;
  }

  const total = roundToTwoDecimals(data.reduce((sum, item) => sum + Number(item.total || 0), 0));
  const average = roundToTwoDecimals(total / data.length);
  const peak = data.reduce((highest, item) => Number(item.total || 0) > Number(highest.total || 0) ? item : highest, data[0]);

  // Confronto del mese di riferimento con quello precedente (se nel periodo).
  const referenceMonth = state.selectedMultiReportReferenceMonth || getCurrentMonth();
  const referenceIndex = data.findIndex(item => item.month === referenceMonth);
  let comparisonHtml = "–";
  if (referenceIndex > 0) {
    const current = Number(data[referenceIndex].total || 0);
    const previous = Number(data[referenceIndex - 1].total || 0);
    if (previous > 0) {
      const delta = ((current - previous) / previous) * 100;
      const cls = delta > 2 ? "variation-up" : (delta < -2 ? "variation-down" : "variation-flat");
      comparisonHtml = `<span class="${cls}">${delta >= 0 ? "+" : ""}${Math.round(delta)}%</span> (${formatCurrency(current - previous)})`;
    } else if (current > 0) {
      comparisonHtml = `<span class="variation-up">nuove spese</span>`;
    }
  }

  container.innerHTML = `
    <div class="multi-summary-item">
      <span>Vs mese precedente</span>
      <strong>${comparisonHtml}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Totale budget</span>
      <strong>${formatCurrency(total)}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Media mensile</span>
      <strong>${formatCurrency(average)}</strong>
    </div>
    <div class="multi-summary-item">
      <span>Mese più alto</span>
      <strong>${escapeHtml(getMonthLabel(peak.month))} · ${formatCurrency(peak.total)}</strong>
    </div>
  `;
}

function drawMultiReportChart(data) {
  const canvas = document.getElementById("multiReportChart");
  if (!canvas) return;

  const ctx = canvas.getContext("2d");
  const selectedCategories = getSelectedMultiReportCategories();
  const isPercentage = Boolean(state.multiReportPercentageView);
  const monthCount = Math.max(data.length, 1);

  // Larghezza disponibile nel contenitore (schermo), per adattarsi al mobile.
  const wrapper = canvas.parentElement;
  const availableWidth = wrapper ? Math.max(280, wrapper.clientWidth - 20) : 900;
  const isNarrow = availableWidth < 560;

  // Larghezza ideale in base ai mesi; se ci sta nello schermo, niente scroll.
  const perMonth = isNarrow ? 58 : 78;
  const sidePadding = isNarrow ? 132 : 180;
  const idealWidth = monthCount * perMonth + sidePadding;
  const cssWidth = idealWidth <= availableWidth ? availableWidth : idealWidth;
  const cssHeight = isNarrow ? 420 : 560;
  const pixelRatio = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.round(cssWidth * pixelRatio);
  canvas.height = Math.round(cssHeight * pixelRatio);
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  const width = cssWidth;
  const height = cssHeight;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, width, height);

  const padding = isNarrow
    ? { top: 54, right: 16, bottom: 84, left: 60 }
    : { top: 62, right: 34, bottom: 96, left: 92 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  // Valore impilato per un mese, secondo la metrica scelta.
  function stackValue(item, category) {
    return getCategoryValueForMetric(item, category);
  }
  function monthStackTotal(item) {
    return selectedCategories.reduce((sum, category) => sum + stackValue(item, category), 0);
  }

  const totalLimit = Number(state.thresholds.totalLimit || 0);

  const maxStack = isPercentage ? 100 : Math.max(
    ...data.map(item => monthStackTotal(item)),
    ...data.map(item => item.total),
    totalLimit,
    1
  );

  const roughStep = maxStack / 5;
  const stepBase = Math.pow(10, Math.floor(Math.log10(roughStep || 1)));
  const step = isPercentage ? 20 : Math.ceil(roughStep / stepBase) * stepBase;
  const niceMax = isPercentage ? 100 : Math.max(step, Math.ceil(maxStack / step) * step);

  function yScale(value) {
    return padding.top + chartHeight - (value / niceMax) * chartHeight;
  }

  function shortCurrency(value) {
    if (isPercentage) return `${Math.round(value)}%`;
    if (value >= 1000) return `${Math.round(value / 100) / 10}k €`.replace(".", ",");
    return `${Math.round(value)} €`;
  }

  function roundedRect(x, y, rectWidth, rectHeight, radius) {
    const safeRadius = Math.min(radius, Math.abs(rectHeight) / 2, rectWidth / 2);
    ctx.beginPath();
    ctx.roundRect(x, y, rectWidth, rectHeight, safeRadius);
  }

  ctx.strokeStyle = "#dbe3ee";
  ctx.lineWidth = 1;
  ctx.fillStyle = "#64748b";
  ctx.font = "600 12px system-ui";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (let i = 0; i <= 5; i++) {
    const value = step * i;
    const y = yScale(value);
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
    ctx.fillText(shortCurrency(value), padding.left - 12, y);
  }

  if (!isPercentage && totalLimit > 0 && totalLimit <= niceMax) {
    const y = yScale(totalLimit);
    ctx.save();
    ctx.setLineDash([7, 7]);
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#991b1b";
    ctx.font = "700 12px system-ui";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(`Soglia ${shortCurrency(totalLimit)}`, padding.left + 8, y - 6);
  }

  const groupWidth = chartWidth / data.length;

  const segmentsByMonth = {};
  canvas._multiReportLayout = { data, selectedCategories, padding, groupWidth, cssWidth, cssHeight, segmentsByMonth };
  bindMultiReportChartInteractions(canvas);
  const barWidth = Math.min(46, groupWidth * 0.52);

  // Evidenzia il mese di riferimento con una banda leggera dietro la
  // colonna, coerente con l'evidenziazione nella tabella sotto.
  const referenceMonthForChart = state.selectedMultiReportReferenceMonth || getCurrentMonth();
  const referenceIndexForChart = data.findIndex(item => item.month === referenceMonthForChart);
  if (referenceIndexForChart >= 0) {
    const bandX = padding.left + referenceIndexForChart * groupWidth;
    ctx.fillStyle = "rgba(14, 165, 233, 0.10)";
    ctx.fillRect(bandX + 2, padding.top - 6, groupWidth - 4, chartHeight + 30);
  }

  data.forEach((item, index) => {
    const x = padding.left + index * groupWidth + (groupWidth - barWidth) / 2;
    let accumulated = 0;

    const rawTotal = monthStackTotal(item);
    // In vista percentuale ogni colonna è normalizzata a 100.
    const scaleFactor = isPercentage ? (rawTotal > 0 ? 100 / rawTotal : 0) : 1;
    segmentsByMonth[item.month] = [];

    selectedCategories.forEach(category => {
      const categoryIndex = state.categories.indexOf(category);
      const value = stackValue(item, category) * scaleFactor;
      if (value <= 0) return;

      const yTop = yScale(accumulated + value);
      const yBottom = yScale(accumulated);
      const segmentHeight = yBottom - yTop;

      segmentsByMonth[item.month].push({ category, yTop, yBottom });

      ctx.fillStyle = getCategoryColor(categoryIndex);
      if (typeof ctx.roundRect === "function") {
        roundedRect(x, yTop, barWidth, Math.max(segmentHeight, 1), 5);
        ctx.fill();
      } else {
        ctx.fillRect(x, yTop, barWidth, Math.max(segmentHeight, 1));
      }
      accumulated += value;
    });

    if (accumulated === 0) {
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(x, yScale(0) - 2, barWidth, 2);
    }

    const label = item.month.slice(5, 7) + "/" + item.month.slice(2, 4);
    const isReferenceLabel = item.month === referenceMonthForChart;
    ctx.fillStyle = isReferenceLabel ? "#0369a1" : "#334155";
    ctx.font = isReferenceLabel ? "800 12px system-ui" : "700 12px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(label, x + barWidth / 2, height - padding.bottom + 20);
  });

  if (!isPercentage) {
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();

    data.forEach((item, index) => {
      const x = padding.left + index * groupWidth + groupWidth / 2;
      const y = yScale(monthStackTotal(item));
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });

    ctx.stroke();

    data.forEach((item, index) => {
      const x = padding.left + index * groupWidth + groupWidth / 2;
      const monthTotal = monthStackTotal(item);
      const y = yScale(monthTotal);

      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (monthTotal > 0) {
        ctx.fillStyle = "#0f172a";
        ctx.font = "700 12px system-ui";
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(shortCurrency(monthTotal), x, y - 10);
      }
    });
  }

  ctx.fillStyle = "#0f172a";
  ctx.font = "800 18px system-ui";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const metricLabel = getMultiReportMetricLabel();
  ctx.fillText(
    isPercentage ? `Composizione ${metricLabel.toLowerCase()} per mese` : `${metricLabel} per categoria e totale mensile`,
    padding.left,
    18
  );

  ctx.fillStyle = "#64748b";
  ctx.font = "600 12px system-ui";
  ctx.fillText(
    isPercentage
      ? "Ogni colonna = 100%: quota di ciascuna categoria sul totale del mese"
      : "Barre: categorie selezionate · Linea: totale del mese · Linea rossa: soglia",
    padding.left,
    42
  );
}

function resolveMultiReportChartHit(canvas, clientX, clientY) {
  const layout = canvas._multiReportLayout;
  if (!layout || !layout.data.length) return null;

  const rect = canvas.getBoundingClientRect();
  const scaleX = layout.cssWidth / rect.width;
  const scaleY = layout.cssHeight / rect.height;
  const x = (clientX - rect.left) * scaleX;
  const y = (clientY - rect.top) * scaleY;
  const relativeX = x - layout.padding.left;
  if (relativeX < 0) return null;

  const index = Math.floor(relativeX / layout.groupWidth);
  if (index < 0 || index >= layout.data.length) return null;

  const item = layout.data[index];
  const segments = layout.segmentsByMonth[item.month] || [];
  const hitSegment = segments.find(seg => y >= seg.yTop && y <= seg.yBottom);

  return { item, category: hitSegment ? hitSegment.category : null };
}

function handleMultiReportChartTap(canvas, clientX, clientY) {
  const hit = resolveMultiReportChartHit(canvas, clientX, clientY);
  if (!hit) return;
  renderMultiReportMonthDetail(hit.item, lastMultiReportSelectedCategories, hit.category);

  // Porta in vista il pannello di dettaglio (utile su schermi piccoli).
  const detail = document.getElementById("multiReportMonthDetail");
  if (detail && typeof detail.scrollIntoView === "function") {
    detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function bindMultiReportChartInteractions(canvas) {
  if (canvas._multiReportInteractionsBound) return;
  canvas._multiReportInteractionsBound = true;

  // Mouse / trackpad.
  canvas.addEventListener("click", event => {
    // Ignora i click sintetici generati dopo un touch (li gestisce touchend).
    if (canvas._suppressNextClick) {
      canvas._suppressNextClick = false;
      return;
    }
    handleMultiReportChartTap(canvas, event.clientX, event.clientY);
  });

  // Touch: distingue un tap da uno scroll orizzontale.
  let startX = 0;
  let startY = 0;
  let moved = false;

  canvas.addEventListener("touchstart", event => {
    const touch = event.changedTouches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    moved = false;
  }, { passive: true });

  canvas.addEventListener("touchmove", event => {
    const touch = event.changedTouches[0];
    if (Math.abs(touch.clientX - startX) > 10 || Math.abs(touch.clientY - startY) > 10) {
      moved = true;
    }
  }, { passive: true });

  canvas.addEventListener("touchend", event => {
    if (moved) return; // era uno scroll, non un tap
    const touch = event.changedTouches[0];
    canvas._suppressNextClick = true;
    handleMultiReportChartTap(canvas, touch.clientX, touch.clientY);
  });
}

// Ultimo dataset e categorie usati dal report, per il drill-down del
// pannello di dettaglio senza doverli ricalcolare (ricalcolarli poteva
// restituire null e far sparire il pannello).
let lastMultiReportData = [];
let lastMultiReportSelectedCategories = [];

// Stato corrente del pannello di dettaglio, per ripristinarlo dopo un
// re-render (es. quando si nasconde/mostra una categoria dal pannello).
let currentDetailMonth = null;
let currentDetailFocusCategory = null;

// Recupera l'item di un mese in modo sicuro: prima dalla cache, poi (se
// mancante) ricostruendolo dai dati correnti. Non restituisce mai null
// per un mese valido, così il pannello di dettaglio non sparisce.
function getMultiReportItemSafe(month) {
  let item = lastMultiReportData.find(entry => entry.month === month);
  if (item) return item;

  const fresh = getMultiReportData();
  lastMultiReportData = fresh;
  lastMultiReportSelectedCategories = getSelectedMultiReportCategories();
  item = fresh.find(entry => entry.month === month);
  return item || null;
}

function renderMultiReportMonthDetail(item, selectedCategories, focusCategory = null) {
  const container = document.getElementById("multiReportMonthDetail");
  if (!container) return;

  if (!item) {
    currentDetailMonth = null;
    currentDetailFocusCategory = null;
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  currentDetailMonth = item.month;
  currentDetailFocusCategory = focusCategory || null;
  container.classList.remove("hidden");

  // Vista dettaglio di UNA categoria: elenco delle singole spese reali.
  if (focusCategory) {
    const expenses = getMonthlyExpenses(item.month)
      .filter(expense => expense.category === focusCategory)
      .slice()
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const categoryIndex = state.categories.indexOf(focusCategory);
    const isVisible = selectedCategories.includes(focusCategory);

    container.innerHTML = `
      <div class="month-detail-header">
        <strong class="${isVisible ? "" : "detail-category-off"}">
          <span class="legend-color" style="background:${getCategoryColor(categoryIndex)}"></span>
          ${escapeHtml(focusCategory)} · ${escapeHtml(getMonthLabel(item.month))}
        </strong>
        <span class="month-detail-header-actions">
          <button
            type="button"
            class="icon-button ${isVisible ? "" : "visibility-off"}"
            data-detail-action="toggle-visibility"
            data-month="${escapeAttributeForHtml(item.month)}"
            data-category="${escapeAttributeForHtml(focusCategory)}"
            title="${isVisible ? "Nascondi dal grafico" : "Mostra nel grafico"}"
            aria-label="${isVisible ? "Nascondi" : "Mostra"} ${escapeAttributeForHtml(focusCategory)} nel grafico"
            aria-pressed="${isVisible}"
          >👁️</button>
          <button type="button" class="secondary small" data-detail-action="back" data-month="${escapeAttributeForHtml(item.month)}">Tutte le categorie</button>
        </span>
      </div>
      <div class="month-detail-expenses">
        ${expenses.length ? expenses.map(expense => `
          <button type="button" class="month-detail-expense" data-detail-action="edit" data-expense-id="${escapeAttributeForHtml(String(expense.id))}" data-month="${escapeAttributeForHtml(item.month)}">
            <span class="detail-expense-date">${escapeHtml(expense.date || "")}</span>
            <span class="detail-expense-desc">${escapeHtml(expense.description || "(senza descrizione)")}</span>
            <span class="detail-expense-amount">${formatCurrency(Number(expense.amount || 0))}</span>
          </button>
        `).join("") : `<p class="empty">Nessuna spesa in questa categoria per il mese.</p>`}
      </div>
    `;
    return;
  }

  // Vista riepilogo del mese: TUTTE le categorie (le nascoste barrate),
  // ognuna cliccabile per aprirne il dettaglio. Prima le visibili per
  // importo decrescente, poi le nascoste.
  const selectedSet = new Set(selectedCategories);
  const rows = state.categories
    .map(category => ({
      category,
      amount: getCategoryValueForMetric(item, category),
      active: selectedSet.has(category)
    }))
    .sort((a, b) => (Number(b.active) - Number(a.active)) || (b.amount - a.amount));

  container.innerHTML = `
    <div class="month-detail-header">
      <strong>${escapeHtml(getMonthLabel(item.month))}</strong>
      <span>Totale: ${formatMonthTotalWithVoucher(item, selectedCategories, getMonthTotalForMetric(item, selectedCategories))}</span>
    </div>
    <div class="month-detail-rows">
      ${rows.map(row => {
        const categoryIndex = state.categories.indexOf(row.category);
        return `
          <button type="button" class="month-detail-row month-detail-row-button ${row.active ? "" : "month-detail-row-off"}" data-detail-action="category" data-month="${escapeAttributeForHtml(item.month)}" data-category="${escapeAttributeForHtml(row.category)}">
            <span class="legend-color" style="background:${getCategoryColor(categoryIndex)}"></span>
            <span class="month-detail-category">${escapeHtml(row.category)}</span>
            <span class="month-detail-amount">${row.amount > 0 ? formatValueWithVoucher(item, row.category, row.amount) : "–"}</span>
          </button>
        `;
      }).join("")}
    </div>
    <p class="hint">Le categorie barrate sono nascoste dal grafico: tocca una categoria e usa 👁️ per mostrarla o nasconderla.</p>
  `;
}

// Delega dei click nel pannello di dettaglio, usando i dati già in memoria.
function handleMultiReportDetailClick(event) {
  const button = event.target.closest("[data-detail-action]");
  if (!button) return;

  const action = button.dataset.detailAction;
  const month = button.dataset.month;

  if (action === "edit") {
    openExpenseEditorFromReport(button.dataset.expenseId, month);
    return;
  }

  // Recupero sicuro: non fa mai sparire il pannello per un mese valido.
  const item = getMultiReportItemSafe(month);
  if (!item) return;

  if (action === "back") {
    renderMultiReportMonthDetail(item, lastMultiReportSelectedCategories, null);
  } else if (action === "category") {
    renderMultiReportMonthDetail(item, lastMultiReportSelectedCategories, button.dataset.category);
  } else if (action === "toggle-visibility") {
    const category = button.dataset.category;
    const isVisible = lastMultiReportSelectedCategories.includes(category);
    // Il re-render di renderMultiReport ripristinerà il pannello sullo
    // stesso mese/categoria grazie a currentDetailMonth/FocusCategory.
    toggleMultiReportCategoryFilter(category, !isVisible);
  }
}

function openExpenseEditorFromReport(expenseId, month) {
  state.selectedExpensesMonth = month;
  state.selectedExpensesDateFrom = getMonthStartDate(month);
  state.selectedExpensesDateTo = getMonthEndDate(month);
  state.selectedExpenseCategories = [];
  state.selectedExpenseDescriptionSearch = "";
  saveState();
  showView("expensesView", { preserveExpenseFilters: true });
  setTimeout(() => startEditExpense(expenseId), 60);
}

function renderMultiReportLegend() {
  const container = document.getElementById("multiReportLegend");
  if (!container) return;

  // La gestione mostra/nascondi delle categorie vive ora nel pannello di
  // dettaglio (tocca il grafico); la legenda spiega solo linea e soglia.
  container.innerHTML = `
    <span class="legend-item">
      <span class="legend-line"></span>
      Totale budget mensile
    </span>
    <span class="legend-item">
      <span class="legend-threshold"></span>
      Soglia mensile
    </span>
  `;
}

function renderMultiReportTable(data) {
  const container = document.getElementById("multiReportTable");
  if (!container) return;

  const selectedCategories = getSelectedMultiReportCategories();

  if (!data.length || !selectedCategories.length) {
    container.innerHTML = `<p class="empty">Nessun dato da mostrare per le categorie e i mesi selezionati.</p>`;
    return;
  }

  const referenceMonth = state.selectedMultiReportReferenceMonth || getCurrentMonth();
  const metricLabel = getMultiReportMetricLabel();

  // Una riga per categoria: totale periodo, media, valore del mese di
  // riferimento e sua variazione % rispetto alla media del periodo.
  const categoryRows = selectedCategories.map(category => {
    const perMonth = data.map(item => getCategoryValueForMetric(item, category));
    const periodTotal = roundToTwoDecimals(perMonth.reduce((sum, value) => sum + value, 0));
    const average = data.length ? periodTotal / data.length : 0;
    const referenceItem = data.find(item => item.month === referenceMonth);
    const referenceValue = referenceItem ? getCategoryValueForMetric(referenceItem, category) : 0;
    const variation = average > 0 ? ((referenceValue - average) / average) * 100 : 0;
    return { category, perMonth, periodTotal, average, referenceValue, variation };
  });

  const sortMode = state.multiReportTableSort || "total";
  categoryRows.sort((a, b) => {
    if (sortMode === "variation") return b.variation - a.variation;
    if (sortMode === "name") return a.category.localeCompare(b.category);
    return b.periodTotal - a.periodTotal;
  });

  const monthHeaders = data.map(item =>
    `<th class="${item.month === referenceMonth ? "reference-month" : ""}">${escapeHtml(getMonthLabel(item.month).replace(" ", "\u00A0"))}</th>`
  ).join("");

  const bodyRows = categoryRows.map(row => {
    const categoryIndex = state.categories.indexOf(row.category);
    const cells = data.map(item => {
      const value = getCategoryValueForMetric(item, row.category);
      const isReference = item.month === referenceMonth;
      if (value <= 0) {
        return `<td class="${isReference ? "reference-month" : ""}">–</td>`;
      }
      return `
        <td class="${isReference ? "reference-month" : ""}">
          <button type="button" class="table-cell-button" data-detail-action="category" data-month="${escapeAttributeForHtml(item.month)}" data-category="${escapeAttributeForHtml(row.category)}">
            ${formatValueWithVoucher(item, row.category, value)}
          </button>
        </td>
      `;
    }).join("");

    const variationClass = row.variation > 5 ? "variation-up" : (row.variation < -5 ? "variation-down" : "variation-flat");
    const variationText = row.average > 0
      ? `${row.variation >= 0 ? "+" : ""}${Math.round(row.variation)}%`
      : "–";

    return `
      <tr>
        <th class="category-cell">
          <span class="legend-color" style="background:${getCategoryColor(categoryIndex)}"></span>
          ${escapeHtml(row.category)}
        </th>
        ${cells}
        <td><strong>${formatCurrency(row.periodTotal)}</strong></td>
        <td>${formatCurrency(row.average)}</td>
        <td class="${variationClass}">${variationText}</td>
      </tr>
    `;
  }).join("");

  // Riga totale per mese in fondo.
  const totalCells = data.map(item => {
    const monthTotal = getMonthTotalForMetric(item, selectedCategories);
    const isReference = item.month === referenceMonth;
    return `<td class="${isReference ? "reference-month" : ""}"><strong>${formatMonthTotalWithVoucher(item, selectedCategories, monthTotal)}</strong></td>`;
  }).join("");
  const grandTotal = roundToTwoDecimals(categoryRows.reduce((sum, row) => sum + row.periodTotal, 0));

  container.innerHTML = `
    <div class="table-sort-controls">
      <label>
        Ordina per
        <select id="multiReportTableSortSelect" onchange="setMultiReportTableSort(this.value)">
          <option value="total" ${sortMode === "total" ? "selected" : ""}>Spesa totale</option>
          <option value="variation" ${sortMode === "variation" ? "selected" : ""}>Variazione %</option>
          <option value="name" ${sortMode === "name" ? "selected" : ""}>Nome categoria</option>
        </select>
      </label>
      <span class="table-metric-note">Valori: ${escapeHtml(metricLabel)}</span>
      <button type="button" class="secondary small" onclick="exportMultiReportTableCsv()">Esporta CSV</button>
    </div>
    <div class="multi-table">
      <table>
        <thead>
          <tr>
            <th class="category-cell">Categoria</th>
            ${monthHeaders}
            <th>Totale</th>
            <th>Media</th>
            <th>Var. vs media</th>
          </tr>
        </thead>
        <tbody>${bodyRows}</tbody>
        <tfoot>
          <tr>
            <th class="category-cell">Totale mese</th>
            ${totalCells}
            <td><strong>${formatCurrency(grandTotal)}</strong></td>
            <td>–</td>
            <td>–</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function setMultiReportTableSort(mode) {
  state.multiReportTableSort = mode;
  saveState();
  renderMultiReportTable(getMultiReportData());
}
window.setMultiReportTableSort = setMultiReportTableSort;

function exportMultiReportTableCsv() {
  const data = lastMultiReportData.length ? lastMultiReportData : getMultiReportData();
  const selectedCategories = lastMultiReportSelectedCategories.length
    ? lastMultiReportSelectedCategories
    : getSelectedMultiReportCategories();

  if (!data.length || !selectedCategories.length) {
    appAlert("Nessun dato da esportare per il periodo e le categorie selezionate.", "Esporta tabella");
    return;
  }

  const header = ["Categoria", ...data.map(item => getMonthLabel(item.month)), "Totale periodo", "Media mensile"];
  const rows = selectedCategories.map(category => {
    const perMonth = data.map(item => getCategoryValueForMetric(item, category));
    const periodTotal = roundToTwoDecimals(perMonth.reduce((sum, value) => sum + value, 0));
    const average = roundToTwoDecimals(periodTotal / data.length);
    return [category, ...perMonth.map(value => roundToTwoDecimals(value)), periodTotal, average];
  });
  const totalsRow = [
    "Totale mese",
    ...data.map(item => getMonthTotalForMetric(item, selectedCategories)),
    roundToTwoDecimals(rows.reduce((sum, row) => sum + Number(row[row.length - 2] || 0), 0)),
    ""
  ];

  const csv = [header, ...rows, totalsRow]
    .map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(";"))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const firstMonth = data[0].month;
  const lastMonth = data[data.length - 1].month;

  const link = document.createElement("a");
  link.href = url;
  link.download = `report-categorie-${firstMonth}-${lastMonth}.csv`;
  link.click();

  URL.revokeObjectURL(url);
}
window.exportMultiReportTableCsv = exportMultiReportTableCsv;

function renderThresholdForm() {
  syncTotalLimitWithCategories();
  const totalLimitInput = document.getElementById("totalLimit");
  if (totalLimitInput) totalLimitInput.value = state.thresholds.totalLimit || "";

  const container = document.getElementById("categoryLimitsForm");
  if (!container) return;
  container.innerHTML = state.categories
    .map(category => `
      <label>
        Soglia ${escapeHtml(category)}
        <input 
          type="number" 
          step="0.01" 
          min="0" 
          data-category-limit="${escapeHtml(category)}" 
          value="${state.thresholds.categoryLimits[category] || ""}" 
        />
      </label>
    `)
    .join("");
}

// Tiene traccia, solo per la sessione corrente (non salvato), di quali
// pannelli categoria sono aperti, così restano aperti dopo un salvataggio.
const openCategoryPanels = new Set();

function toggleCategoryPanel(category, isOpen) {
  if (isOpen) {
    openCategoryPanels.add(category);
  } else {
    openCategoryPanels.delete(category);
  }
}

function renderCategoriesList() {
  const container = document.getElementById("categoriesList");
  sortCategoriesByOrder();

  if (state.categories.length === 0) {
    container.innerHTML = `<p class="empty">Nessuna categoria presente.</p>`;
    return;
  }

  container.innerHTML = state.categories.map((category, index) => {
    const used = state.expenses.some(expense => expense.category === category);
    const settings = getCategorySettings(category);
    const monthlyLimit = state.thresholds.categoryLimits[category];
    const summaryLimitText = monthlyLimit ? `${formatCurrency(monthlyLimit)}/mese` : "Nessuna soglia";
    const isOpen = openCategoryPanels.has(category);

    return `
      <details class="category-row" ${isOpen ? "open" : ""} ontoggle="toggleCategoryPanel('${escapeAttributeForHtml(category)}', this.open)">
        <summary class="category-summary">
          <span class="category-summary-name">${escapeHtml(category)}</span>
          <span class="category-summary-meta">
            <span class="category-summary-limit">${summaryLimitText}</span>
          </span>
        </summary>
        <div class="category-settings-row">
          <label>
            Categoria
            <input class="category-name-input" value="${escapeAttributeForHtml(category)}" data-category-index="${index}" data-category-old-name="${escapeAttributeForHtml(category)}" />
          </label>
          <label>
            Ordine
            <input type="number" step="1" value="${Number(settings.order || (index + 1) * 10)}" data-category-order="${index}" />
          </label>
          <label>
            Soglia mensile
            <input type="number" step="0.01" min="0" value="${state.thresholds.categoryLimits[category] || ""}" data-category-inline-limit="${index}" />
          </label>
          <label>
            Soglia obiettivo
            <input type="number" step="0.01" min="0" value="${settings.targetLimit || ""}" data-category-target-limit="${index}" />
          </label>
          <label>
            Riduzione %
            <input type="number" step="1" min="0" max="100" value="${settings.reductionGoal || ""}" data-category-reduction-goal="${index}" />
          </label>
          <label>
            Ripartizione predefinita
            <select data-category-split-mode="${index}" onchange="updateCategorySplitMode(${index}, this.value)">
              <option value="none" ${settings.splitMode === "none" ? "selected" : ""}>Nessuna</option>
              <option value="custom-months" ${settings.splitMode === "custom-months" ? "selected" : ""}>Mensile personalizzata</option>
              <option value="calendar-year" ${settings.splitMode === "calendar-year" ? "selected" : ""}>Annuale su anno solare</option>
            </select>
          </label>
          <label class="${settings.splitMode === "custom-months" ? "" : "hidden"}" data-category-months-box="${index}">
            Mesi
            <input type="number" min="2" max="12" step="1" value="${settings.months || 2}" data-category-split-months="${index}" onchange="updateCategorySplitMonths(${index}, this.value)" />
          </label>
        </div>
        <div class="category-actions">
          <button class="secondary small" onclick="saveCategoryByIndex(${index})">Salva</button>
          <button class="danger small" onclick="deleteCategoryByIndex(${index})" ${used ? "title='Categoria usata da alcune spese'" : ""}>Elimina</button>
        </div>
      </details>
    `;
  }).join("");
}

function updateCategorySplitMode(index, splitMode) {
  const category = state.categories[index];
  if (!category) return;

  const current = getCategorySettings(category);
  state.categorySettings[category] = normalizeCategorySettings({
    ...current,
    splitMode,
    months: splitMode === "calendar-year" ? 12 : current.months
  }, category);

  saveState();
  renderCategoriesList();
  applyCategoryDefaultSplit();
}

function updateCategorySplitMonths(index, value) {
  const category = state.categories[index];
  if (!category) return;

  const current = getCategorySettings(category);
  state.categorySettings[category] = normalizeCategorySettings({
    ...current,
    splitMode: "custom-months",
    months: Number(value || current.months || 2)
  }, category);

  saveState();
  applyCategoryDefaultSplit();
}

function saveCategoryByIndex(index) {
  const oldName = state.categories[index];
  if (!oldName) return;

  const input = document.querySelector(`[data-category-index="${index}"]`);
  const orderInput = document.querySelector(`[data-category-order="${index}"]`);
  const limitInput = document.querySelector(`[data-category-inline-limit="${index}"]`);
  const targetLimitInput = document.querySelector(`[data-category-target-limit="${index}"]`);
  const reductionGoalInput = document.querySelector(`[data-category-reduction-goal="${index}"]`);
  if (!input) return;

  const newName = input.value.trim();
  const order = Number(orderInput?.value || getCategorySettings(oldName).order || (index + 1) * 10);
  const limit = Number(limitInput?.value || 0);
  const targetLimit = Number(targetLimitInput?.value || 0);
  const reductionGoal = Number(reductionGoalInput?.value || 0);

  if (!newName) {
    alert("Il nome della categoria non può essere vuoto.");
    renderAll();
    return;
  }

  if (newName !== oldName && state.categories.some(category => category.toLowerCase() === newName.toLowerCase())) {
    alert("Esiste già una categoria con questo nome.");
    renderAll();
    return;
  }

  state.categories[index] = newName;

  state.expenses = state.expenses.map(expense => ({
    ...expense,
    category: expense.category === oldName ? newName : expense.category
  }));

  if (!state.categorySettings) state.categorySettings = {};
  state.thresholds.categoryLimits[newName] = state.thresholds.categoryLimits[oldName] || 0;
  state.categorySettings[newName] = state.categorySettings[oldName] || getDefaultCategorySettings(newName);
  state.categorySettings[newName] = normalizeCategorySettings(state.categorySettings[newName], newName);
  state.categorySettings[newName] = normalizeCategorySettings({
    ...state.categorySettings[newName],
    order: Number.isFinite(order) ? order : (index + 1) * 10,
    targetLimit: Number.isFinite(targetLimit) ? targetLimit : 0,
    reductionGoal: Number.isFinite(reductionGoal) ? reductionGoal : 0
  }, newName);
  state.thresholds.categoryLimits[newName] = Number.isFinite(limit) ? limit : 0;

  if (newName !== oldName) {
    delete state.thresholds.categoryLimits[oldName];
    delete state.categorySettings[oldName];
    if (openCategoryPanels.has(oldName)) {
      openCategoryPanels.delete(oldName);
      openCategoryPanels.add(newName);
    }
  }

  sortCategoriesByOrder();
  syncTotalLimitWithCategories();
  sortCategoriesByOrder();
  saveState();
  renderAll();
}

const renameCategoryByIndex = saveCategoryByIndex;

function deleteCategoryByIndex(index) {
  const categoryName = state.categories[index];
  if (!categoryName) return;
  deleteCategory(categoryName);
}


function getFamilyBudgetMonths() {
  const referenceMonth = state.selectedFamilyBudgetReferenceMonth || getCurrentMonth();
  const monthsBefore = Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsBefore || 0), 0), 12);
  const monthsAfter = Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsAfter || 0), 0), 12);
  return getMonthRangeAround(referenceMonth, monthsBefore, monthsAfter);
}

function updateFamilyBudgetFilterSummary() {
  const summary = document.getElementById("familyBudgetFilterSummary");
  if (!summary) return;

  const referenceMonth = state.selectedFamilyBudgetReferenceMonth || getCurrentMonth();
  const monthsBefore = Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsBefore || 0), 0), 12);
  const monthsAfter = Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsAfter || 0), 0), 12);

  summary.textContent = `${getMonthLabel(referenceMonth)} · -${monthsBefore} / +${monthsAfter} mesi`;
}

function renderFamilyBudgetRangeSelectors() {
  const beforeSelect = document.getElementById("familyBudgetMonthsBefore");
  const afterSelect = document.getElementById("familyBudgetMonthsAfter");

  if (!beforeSelect || !afterSelect) return;

  const options = Array.from({ length: 13 }, (_, index) => {
    return `<option value="${index}">${index}</option>`;
  }).join("");

  beforeSelect.innerHTML = options;
  afterSelect.innerHTML = options;

  beforeSelect.value = String(Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsBefore || 0), 0), 12));
  afterSelect.value = String(Math.min(Math.max(Number(state.selectedFamilyBudgetMonthsAfter || 0), 0), 12));
}

function getIncomesForMonth(month) {
  return state.incomes.filter(income => income.month === month);
}

function getIncomeTotalForMonth(month) {
  return roundToTwoDecimals(getIncomesForMonth(month).reduce((sum, income) => sum + Number(income.amount || 0), 0));
}

function getIncomeTotalForMonths(months) {
  return roundToTwoDecimals(months.reduce((sum, month) => sum + getIncomeTotalForMonth(month), 0));
}

function resetFamilyIncomeForm() {
  const idInput = document.getElementById("incomeId");
  const monthInput = document.getElementById("incomeMonth");
  const descriptionInput = document.getElementById("incomeDescription");
  const amountInput = document.getElementById("incomeAmount");
  const saveButton = document.getElementById("saveIncomeButton");
  const cancelButton = document.getElementById("cancelIncomeEditButton");

  editingIncomeId = null;

  if (idInput) idInput.value = "";
  if (monthInput) monthInput.value = state.selectedFamilyBudgetReferenceMonth || getCurrentMonth();
  renderMonthPickerButton("incomeMonthButton", monthInput?.value || state.selectedFamilyBudgetReferenceMonth || getCurrentMonth());
  if (descriptionInput) descriptionInput.value = "";
  if (amountInput) amountInput.value = "";
  if (saveButton) saveButton.textContent = "Salva entrata";
  if (cancelButton) cancelButton.classList.add("hidden");
}

function saveFamilyIncome(event) {
  event.preventDefault();

  const idInput = document.getElementById("incomeId");
  const month = document.getElementById("incomeMonth")?.value || getCurrentMonth();
  const description = document.getElementById("incomeDescription")?.value.trim() || "Entrata";
  const amount = Number(document.getElementById("incomeAmount")?.value || 0);
  const id = idInput?.value || "";

  if (!month) {
    alert("Inserisci il mese dell'entrata.");
    return;
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    alert("Inserisci un importo entrata maggiore di zero.");
    return;
  }

  if (id) {
    const index = state.incomes.findIndex(income => income.id === id);
    if (index !== -1) {
      state.incomes[index] = {
        ...state.incomes[index],
        month,
        description,
        amount: roundToTwoDecimals(amount)
      };
    }
  } else {
    state.incomes.push({
      id: createId(),
      month,
      description,
      amount: roundToTwoDecimals(amount)
    });
  }

  state.selectedFamilyBudgetReferenceMonth = month;
  saveState();
  resetFamilyIncomeForm();
  renderFamilyBudget();
}

function startEditIncome(id) {
  const income = state.incomes.find(item => item.id === id);
  if (!income) return;

  editingIncomeId = id;

  const idInput = document.getElementById("incomeId");
  const monthInput = document.getElementById("incomeMonth");
  const descriptionInput = document.getElementById("incomeDescription");
  const amountInput = document.getElementById("incomeAmount");
  const saveButton = document.getElementById("saveIncomeButton");
  const cancelButton = document.getElementById("cancelIncomeEditButton");

  if (idInput) idInput.value = income.id;
  if (monthInput) monthInput.value = income.month;
  renderMonthPickerButton("incomeMonthButton", income.month);
  if (descriptionInput) descriptionInput.value = income.description || "";
  if (amountInput) amountInput.value = Number(income.amount || 0);
  if (saveButton) saveButton.textContent = "Aggiorna entrata";
  if (cancelButton) cancelButton.classList.remove("hidden");
}

function deleteIncome(id) {
  const confirmed = confirm("Vuoi eliminare questa entrata?");
  if (!confirmed) return;

  state.incomes = state.incomes.filter(income => income.id !== id);
  saveState();

  if (editingIncomeId === id) {
    resetFamilyIncomeForm();
  }

  renderFamilyBudget();
}

function renderFamilyIncomeList() {
  const container = document.getElementById("familyIncomeList");
  if (!container) return;

  const months = getFamilyBudgetMonths();
  const visibleIncomes = state.incomes
    .filter(income => months.includes(income.month))
    .sort((a, b) => b.month.localeCompare(a.month) || (a.description || "").localeCompare(b.description || ""));

  if (visibleIncomes.length === 0) {
    container.innerHTML = `<p class="empty">Nessuna entrata nel periodo visualizzato.</p>`;
    return;
  }

  container.innerHTML = visibleIncomes.map(income => `
    <div class="settings-row income-row">
      <div>
        <strong>${escapeHtml(income.description || "Entrata")}</strong><br>
        <span>${getMonthLabel(income.month)}</span>
      </div>
      <div class="income-actions">
        <strong>${formatCurrency(income.amount)}</strong>
        <button class="secondary small" type="button" onclick="startEditIncome('${income.id}')">Modifica</button>
        <button class="danger small" type="button" onclick="deleteIncome('${income.id}')">Elimina</button>
      </div>
    </div>
  `).join("");
}

function renderFamilyBudgetReport() {
  const container = document.getElementById("familyBudgetReport");
  if (!container) return;

  const months = getFamilyBudgetMonths();

  let totalIncome = 0;
  let totalGrossExpenses = 0;
  let totalVoucher = 0;
  let totalReimbursements = 0;
  let totalNetExpenses = 0;

  const categoryTotals = {};
  state.categories.forEach(category => { categoryTotals[category] = 0; });

  const rows = months.map(month => {
    const expenses = getMonthlyExpenses(month);
    const reimbursements = getGenericReimbursementsForMonth(month);

    const grossTotalsByCategory = getTotalsByCategory(expenses);
    const monthGrossExpensesTotal = getTotal(expenses);
    const monthVoucherTotal = getVoucherTotal(expenses);
    const monthReimbursementTotal = getGenericReimbursementTotal(reimbursements);
    const monthNetExpensesTotal = getNetBudgetTotal(expenses, reimbursements);
    const monthIncomeTotal = getIncomeTotalForMonth(month);

    const result = roundToTwoDecimals(monthIncomeTotal - monthGrossExpensesTotal);
    const netResult = roundToTwoDecimals(monthIncomeTotal - monthNetExpensesTotal);

    totalIncome = roundToTwoDecimals(totalIncome + monthIncomeTotal);
    totalGrossExpenses = roundToTwoDecimals(totalGrossExpenses + monthGrossExpensesTotal);
    totalVoucher = roundToTwoDecimals(totalVoucher + monthVoucherTotal);
    totalReimbursements = roundToTwoDecimals(totalReimbursements + monthReimbursementTotal);
    totalNetExpenses = roundToTwoDecimals(totalNetExpenses + monthNetExpensesTotal);

    state.categories.forEach(category => {
      categoryTotals[category] = roundToTwoDecimals((categoryTotals[category] || 0) + Number(grossTotalsByCategory[category] || 0));
    });

    const categoryCells = state.categories.map(category => {
      return `<td>${formatCurrency(grossTotalsByCategory[category] || 0)}</td>`;
    }).join("");

    return `
      <tr>
        <td><strong>${getMonthLabel(month)}</strong></td>
        <td class="${result >= 0 ? "positive-result" : "negative-result"}"><strong>${formatCurrency(result)}</strong></td>
        <td>${formatCurrency(monthVoucherTotal)}</td>
        <td>${formatCurrency(monthReimbursementTotal)}</td>
        <td class="${netResult >= 0 ? "positive-result" : "negative-result"}"><strong>${formatCurrency(netResult)}</strong></td>
        <td>${formatCurrency(monthGrossExpensesTotal)}</td>
        <td>${formatCurrency(monthIncomeTotal)}</td>
        ${categoryCells}
      </tr>
    `;
  }).join("");

  const generalResult = roundToTwoDecimals(totalIncome - totalGrossExpenses);
  const generalNetResult = roundToTwoDecimals(totalIncome - totalNetExpenses);

  const footerCategoryCells = state.categories.map(category => {
    return `<td>${formatCurrency(categoryTotals[category] || 0)}</td>`;
  }).join("");

  container.innerHTML = `
    <div class="multi-table family-budget-table">
      <table>
        <thead>
          <tr>
            <th>Mese</th>
            <th>Saldo lordo</th>
            <th>Voucher</th>
            <th>Rimborsi</th>
            <th>Saldo netto</th>
            <th>Totale spese</th>
            <th>Entrate</th>
            ${state.categories.map(category => `<th>${escapeHtml(category)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr>
            <th>Totale periodo</th>
            <th class="${generalResult >= 0 ? "positive-result" : "negative-result"}">${formatCurrency(generalResult)}</th>
            <th>${formatCurrency(totalVoucher)}</th>
            <th>${formatCurrency(totalReimbursements)}</th>
            <th class="${generalNetResult >= 0 ? "positive-result" : "negative-result"}">${formatCurrency(generalNetResult)}</th>
            <th>${formatCurrency(totalGrossExpenses)}</th>
            <th>${formatCurrency(totalIncome)}</th>
            ${footerCategoryCells}
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}

function renderFamilyBudget() {
  const referenceInput = document.getElementById("familyBudgetReferenceMonth");
  if (!state.selectedFamilyBudgetReferenceMonth) {
    state.selectedFamilyBudgetReferenceMonth = getCurrentMonth();
  }

  if (referenceInput) {
    referenceInput.value = state.selectedFamilyBudgetReferenceMonth;
  }
  renderMonthPickerButton("familyBudgetReferenceMonthButton", state.selectedFamilyBudgetReferenceMonth);

  renderFamilyBudgetRangeSelectors();
  updateFamilyBudgetFilterSummary();

  const incomeMonth = document.getElementById("incomeMonth");
  if (incomeMonth && !incomeMonth.value) {
    incomeMonth.value = state.selectedFamilyBudgetReferenceMonth;
  }
  renderMonthPickerButton("incomeMonthButton", incomeMonth?.value || state.selectedFamilyBudgetReferenceMonth);

  renderFamilyIncomeList();
  renderFamilyBudgetReport();
}

function getActiveViewId() {
  return document.querySelector(".view.active")?.id || "dashboardView";
}

function renderAll() {
  sortCategoriesByOrder();

  // Elementi leggeri e condivisi tra le viste (es. il menu categorie usato
  // nel form Aggiungi spesa): vengono sempre tenuti aggiornati.
  renderCategoryOptions();
  renderInputSuggestions();
  renderThresholdForm();
  renderCategoriesList();
  renderBackupStatus();

  // Le sezioni più pesanti (liste, report con grafico su canvas, tabella
  // bilancio familiare) vengono ridisegnate solo se la vista è quella
  // attualmente visibile: quando l'utente cambia vista, showView() si
  // occupa già di aggiornarne il contenuto.
  const activeView = getActiveViewId();

  if (activeView === "dashboardView") renderDashboard();
  if (activeView === "expensesView") renderExpensesList();
  if (activeView === "reportView") renderReport();
  if (activeView === "familyBudgetView") renderFamilyBudget();
}

function updateGenericReimbursementMode() {
  const isGeneric = document.getElementById("isGenericReimbursement")?.checked || false;
  const expenseOnlyFields = document.getElementById("expenseOnlyFields");
  const amountHint = document.getElementById("amountHint");
  const saveButton = document.getElementById("saveExpenseButton");
  const isMultiMonth = document.getElementById("isMultiMonth");
  const multiMonthOptions = document.getElementById("multiMonthOptions");
  const category = document.getElementById("category");
  const description = document.getElementById("description");
  const isSourceReimbursement = Boolean(reimbursementSourceExpenseId);

  if (expenseOnlyFields) {
    expenseOnlyFields.classList.toggle("hidden", isGeneric);
  }

  if (isGeneric) {
    hidePaymentSplitMode();
  }

  if (amountHint) {
    amountHint.textContent = isGeneric
      ? "Importo del rimborso da detrarre dalla categoria scelta."
      : "Importo della spesa.";
  }

  if (saveButton) {
    saveButton.textContent = isGeneric ? "Salva rimborso" : "Salva spesa";
  }

  if (isGeneric) {
    if (isMultiMonth) isMultiMonth.checked = false;
    if (multiMonthOptions) multiMonthOptions.classList.add("hidden");
  }

  if (category) {
    category.disabled = isSourceReimbursement;
  }

  if (description) {
    description.readOnly = isSourceReimbursement;
  }

  const genericCheckbox = document.getElementById("isGenericReimbursement");
  if (genericCheckbox) {
    genericCheckbox.disabled = isSourceReimbursement;
  }
}

function resetReimbursementSourceMode() {
  reimbursementSourceExpenseId = null;

  const category = document.getElementById("category");
  const description = document.getElementById("description");
  const genericCheckbox = document.getElementById("isGenericReimbursement");

  if (category) category.disabled = false;
  if (description) description.readOnly = false;
  if (genericCheckbox) genericCheckbox.disabled = false;
}

function applyCategoryDefaultSplit(options = {}) {
  const categorySelect = document.getElementById("category");
  const isGeneric = document.getElementById("isGenericReimbursement")?.checked || false;
  const isMultiMonth = document.getElementById("isMultiMonth");
  const numberOfMonths = document.getElementById("numberOfMonths");
  const multiMonthOptions = document.getElementById("multiMonthOptions");
  const hint = document.getElementById("categorySplitHint");

  if (!categorySelect || !isMultiMonth || !numberOfMonths || !multiMonthOptions) return;

  const settings = getCategorySettings(categorySelect.value);

  if (isGeneric || settings.splitMode === "none") {
    if (options.forceDefault) {
      isMultiMonth.checked = false;
      multiMonthOptions.classList.add("hidden");
    }
    if (hint) hint.textContent = "";
    syncRecurrenceWithMultiMonth();
    return;
  }

  isMultiMonth.checked = true;
  multiMonthOptions.classList.remove("hidden");
  syncRecurrenceWithMultiMonth();

  if (settings.splitMode === "calendar-year") {
    numberOfMonths.value = "12";
    if (hint) {
      hint.textContent = "Questa categoria è configurata per ripartire la spesa su tutto l'anno solare.";
    }
    return;
  }

  numberOfMonths.value = String(settings.months || 2);
  if (hint) {
    hint.textContent = `Questa categoria è configurata per ripartire la spesa su ${settings.months || 2} mesi.`;
  }
}

function resetAddExpenseForm(form) {
  form.reset();
  resetReimbursementSourceMode();
  setDefaultDate();
  updateGenericReimbursementMode();
  resetPaymentSplitRows();

  const multiMonthOptions = document.getElementById("multiMonthOptions");
  if (multiMonthOptions) {
    multiMonthOptions.classList.add("hidden");
  }

  applyCategoryDefaultSplit({ forceDefault: true });
  syncRecurrenceWithMultiMonth();
}

async function handleExpenseSaved(form) {
  resetAddExpenseForm(form);
  renderAll();

  const addAnother = await showAppModal({
    title: "Spesa salvata",
    message: "Vuoi inserire una nuova spesa?",
    actions: [
      { label: "Sì", value: true },
      { label: "No", value: false, className: "secondary" }
    ]
  });

  if (addAnother) {
    showView("addView");
    const amountInput = document.getElementById("amount");
    if (amountInput) amountInput.focus();
  } else {
    showView("dashboardView");
  }
}


function addExpense(event) {
  event.preventDefault();

  const totalAmount = Number(document.getElementById("amount").value);
  const isGenericReimbursement = document.getElementById("isGenericReimbursement")?.checked || false;
  const date = document.getElementById("date").value;
  const paidDate = document.getElementById("paidDate")?.value || date;
  const isMultiMonth = !isGenericReimbursement && document.getElementById("isMultiMonth").checked;
  const numberOfMonths = Number(document.getElementById("numberOfMonths").value || 1);
  const category = document.getElementById("category").value;
  const categorySettings = getCategorySettings(category);
  const splitMode = isMultiMonth ? categorySettings.splitMode : "none";
  const description = document.getElementById("description").value.trim();
  const createdAt = new Date().toISOString();
  const analytics = collectExpenseAnalyticsFromForm(isMultiMonth);

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    alert(isGenericReimbursement ? "Inserisci un importo rimborso maggiore di zero." : "Inserisci un importo spesa maggiore di zero.");
    return;
  }

  if (!date) {
    alert("Inserisci una data valida.");
    return;
  }

  const paymentBreakdown = isGenericReimbursement ? [] : collectPaymentBreakdownFromForm(totalAmount);
  if (!isGenericReimbursement && !paymentBreakdown) {
    return;
  }

  if (isGenericReimbursement) {
    state.reimbursements.push({
      id: createId(),
      amount: roundToTwoDecimals(totalAmount),
      createdAt,
      activityAt: createdAt,
      category,
      date,
      paidDate,
      month: getMonthFromDate(date),
      description: description || "Rimborso generico",
      sourceExpenseId: reimbursementSourceExpenseId || null
    });

    saveState();
    handleExpenseSaved(event.target);
    return;
  }

  if (!isMultiMonth) {
    state.expenses.push({
      id: createId(),
      amount: roundToTwoDecimals(totalAmount),
      createdAt,
      activityAt: createdAt,
      category,
      date,
      paidDate,
      month: getMonthFromDate(date),
      paymentMethod: getPaymentMethodLabel(paymentBreakdown),
      paymentBreakdown,
      description,
      type: "single",
      ...analytics
    });
  } else {
    const effectiveNumberOfMonths = splitMode === "calendar-year" ? 12 : numberOfMonths;

    if (effectiveNumberOfMonths < 2) {
      alert("Per una spesa plurimensile indica almeno 2 mesi.");
      return;
    }

    const groupId = createId();
    const baseAmount = Math.floor((totalAmount / effectiveNumberOfMonths) * 100) / 100;
    const amounts = Array(effectiveNumberOfMonths).fill(baseAmount);
    const remainder = roundToTwoDecimals(totalAmount - baseAmount * effectiveNumberOfMonths);
    amounts[effectiveNumberOfMonths - 1] = roundToTwoDecimals(amounts[effectiveNumberOfMonths - 1] + remainder);

    for (let i = 0; i < effectiveNumberOfMonths; i++) {
      const installmentTarget = splitMode === "calendar-year"
        ? {
          monthKey: `${date.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`
        }
        : getTargetYearMonth(date, i);
      const installmentDate = splitMode === "calendar-year"
        ? `${installmentTarget.monthKey}-01`
        : getInstallmentDate(date, i);

      state.expenses.push({
        id: createId(),
        groupId,
        amount: amounts[i],
        createdAt,
        activityAt: createdAt,
        originalAmount: totalAmount,
        originalDate: date,
        paidDate,
        splitMode,
        category,
        date: installmentDate,
        month: installmentTarget.monthKey,
        paymentMethod: getPaymentMethodLabel(splitPaymentBreakdownForInstallment(paymentBreakdown, amounts[i], totalAmount)),
        paymentBreakdown: splitPaymentBreakdownForInstallment(paymentBreakdown, amounts[i], totalAmount),
        description: description || `Spesa plurimensile`,
        type: "multi",
        installmentNumber: i + 1,
        installmentTotal: effectiveNumberOfMonths,
        ...analytics,
        recurrenceType: "Plurimensile"
      });
    }
  }

  saveState();

  handleExpenseSaved(event.target);
}


function startReimbursementFromExpense(id) {
  const expense = state.expenses.find(item => item.id === id);
  if (!expense) {
    alert("Spesa non trovata.");
    return;
  }

  reimbursementSourceExpenseId = id;

  showView("addView");
  setDefaultDate();

  const genericCheckbox = document.getElementById("isGenericReimbursement");
  const amount = document.getElementById("amount");
  const category = document.getElementById("category");
  const date = document.getElementById("date");
  const description = document.getElementById("description");

  if (genericCheckbox) genericCheckbox.checked = true;
  if (amount) amount.value = Number(expense.amount || 0).toFixed(2);
  if (category) category.value = expense.category;
  if (date) date.value = getTodayDateString();
  if (description) {
    description.value = expense.description
      ? `Rimborso: ${expense.description}`
      : `Rimborso ${expense.category}`;
  }

  updateGenericReimbursementMode();

  if (amount) {
    amount.focus();
  }
}

function renderEditExpenseForm(expense) {
  const categoryOptions = state.categories
    .map(category => `
      <option value="${escapeHtml(category)}" ${category === expense.category ? "selected" : ""}>
        ${escapeHtml(category)}
      </option>
    `)
    .join("");


  const isMulti = expense.type === "multi";
  const analytics = normalizeExpenseAnalytics(expense);
  const multiWarning = isMulti
    ? `<p class="hint">Questa è una quota di una spesa plurimensile. Puoi modificare solo questa quota oppure applicare alcune modifiche a tutte le quote collegate.</p>`
    : "";

  const multiTotalField = isMulti
    ? `
      <label>
        Importo complessivo
        <input id="editOriginalAmount-${expense.id}" type="number" step="0.01" min="0" value="${Number(getMultiTotalAmount(expense) || 0)}" />
        <span class="hint">Modificando questo valore e attivando "Ridividi importo complessivo", l'app ripartisce il totale su tutte le quote collegate.</span>
      </label>
    `
    : "";

  const multiScopeOptions = isMulti
    ? `
      <div class="edit-scope-box">
        <strong>Applica modifiche alle quote collegate</strong>

        <label class="checkbox-row">
          <input id="editApplyText-${expense.id}" type="checkbox" />
          <span>Applica categoria, descrizione e metodi di pagamento a tutte le quote</span>
        </label>

        <label class="checkbox-row">
          <input id="editRedistributeAmount-${expense.id}" type="checkbox" />
          <span>Ridividi importo complessivo su tutte le quote</span>
        </label>

        <p class="hint">
          La data resta specifica della singola quota. Per cambiare l'intera pianificazione conviene eliminare e reinserire la spesa plurimensile.
        </p>
      </div>
    `
    : "";

  return `
    <form class="edit-expense-form" onsubmit="saveEditedExpense(event, '${expense.id}')">
      <h3>Modifica spesa</h3>
      ${multiWarning}

      <label>
        Importo quota
        <input id="editAmount-${expense.id}" type="number" step="0.01" min="0" value="${Number(expense.amount || 0)}" required />
      </label>

      ${multiTotalField}

      <label>
        Categoria
        <select id="editCategory-${expense.id}" required>
          ${categoryOptions}
        </select>
      </label>

      <label>
        Data competenza
        <input id="editDate-${expense.id}" type="date" value="${escapeHtml(expense.date)}" required />
      </label>

      <label>
        Data pagamento
        <input id="editPaidDate-${expense.id}" type="date" value="${escapeHtml(expense.paidDate || expense.date)}" />
      </label>

      <div class="analytics-fields">
        <label>
          Tipo spesa
          <select id="editNeedType-${expense.id}">
            ${getSelectOptions(expenseNeedTypes, analytics.needType)}
          </select>
        </label>

        <label class="${isMulti ? "hidden" : ""}">
          Ricorrenza
          <select id="editRecurrenceType-${expense.id}">
            ${getSelectOptions(recurrenceTypes, analytics.recurrenceType)}
          </select>
        </label>
        ${isMulti ? `<p class="hint">Ricorrenza: Plurimensile, ricavata automaticamente dalla spesa plurimensile.</p>` : ""}

        <label>
          Risparmiabile
          <select id="editSavingPotential-${expense.id}">
            ${getSelectOptions(savingPotentialLevels, analytics.savingPotential)}
          </select>
        </label>
      </div>

      <details class="optional-fields">
        <summary>Fornitore e tag</summary>
        <label>
          Fornitore / negozio
          <input id="editMerchant-${expense.id}" type="text" value="${escapeAttributeForHtml(analytics.merchant)}" />
        </label>

        <label class="analytics-tags-field">
          Tag
          <input id="editTags-${expense.id}" type="text" value="${escapeAttributeForHtml(getTagsText(analytics.tags))}" />
        </label>
      </details>

      <div class="payment-split-box">
        <div class="section-title compact-title">
          <strong>Metodi di pagamento</strong>
          <button class="secondary small" type="button" onclick="addEditPaymentSplitRow('${expense.id}')">+ Aggiungi metodo</button>
        </div>
        <div id="editPaymentSplitRows-${expense.id}" class="payment-split-rows">
          ${getPaymentBreakdown(expense).map(row => renderEditPaymentSplitRow(expense.id, row, false)).join("")}
        </div>
        ${isMulti ? `<p class="hint">Puoi modificare i metodi della singola quota oppure applicarli a tutte le quote collegate usando l'opzione sotto.</p>` : ""}
      </div>

      <label>
        Descrizione
        <input id="editDescription-${expense.id}" type="text" value="${escapeAttributeForHtml(expense.description || "")}" />
      </label>

      ${multiScopeOptions}

      <div class="edit-actions">
        <button type="submit">Salva</button>
        <button type="button" class="secondary" onclick="cancelEditExpense()">Annulla</button>
      </div>
    </form>
  `;
}

function startEditExpense(id) {
  editingExpenseId = id;
  editingReimbursementId = null;
  renderAll();
}

function cancelEditExpense() {
  editingExpenseId = null;
  renderAll();
}

function saveEditedExpense(event, id) {
  event.preventDefault();

  const expenseIndex = state.expenses.findIndex(expense => expense.id === id);
  if (expenseIndex === -1) {
    alert("Spesa non trovata.");
    editingExpenseId = null;
    renderExpensesList();
    return;
  }

  const existingExpense = state.expenses[expenseIndex];
  const amount = Number(document.getElementById(`editAmount-${id}`).value || 0);
  const category = document.getElementById(`editCategory-${id}`).value;
  const date = document.getElementById(`editDate-${id}`).value;
  const paidDate = document.getElementById(`editPaidDate-${id}`)?.value || date;
  const description = document.getElementById(`editDescription-${id}`).value.trim();
  const editPaymentBreakdown = getEditPaymentBreakdownRows(id);
  const editPaymentTotal = roundToTwoDecimals(editPaymentBreakdown.reduce((sum, row) => sum + Number(row.amount || 0), 0));
  const activityAt = new Date().toISOString();
  const analytics = normalizeExpenseAnalytics({
    type: existingExpense.type || "single",
    merchant: document.getElementById(`editMerchant-${id}`)?.value || "",
    needType: document.getElementById(`editNeedType-${id}`)?.value || "Utile",
    recurrenceType: document.getElementById(`editRecurrenceType-${id}`)?.value || (existingExpense.type === "multi" ? "Plurimensile" : "Una tantum"),
    savingPotential: document.getElementById(`editSavingPotential-${id}`)?.value || "Parzialmente",
    tags: document.getElementById(`editTags-${id}`)?.value || ""
  });

  const isMulti = existingExpense.type === "multi" && existingExpense.groupId;
  const applyTextToAll = isMulti && document.getElementById(`editApplyText-${id}`)?.checked;
  const redistributeAmount = isMulti && document.getElementById(`editRedistributeAmount-${id}`)?.checked;

  if ((!isMulti || applyTextToAll) && editPaymentBreakdown.length === 0) {
    alert("Inserisci almeno un metodo di pagamento.");
    return;
  }

  if ((!isMulti || !applyTextToAll) && Math.abs(editPaymentTotal - roundToTwoDecimals(amount)) >= 0.01) {
    alert(`La somma dei metodi di pagamento è ${formatCurrency(editPaymentTotal)}, ma l'importo della spesa è ${formatCurrency(amount)}.`);
    return;
  }

  if (isMulti && applyTextToAll) {
    const totalForPayments = Number(document.getElementById(`editOriginalAmount-${id}`)?.value || getMultiTotalAmount(existingExpense));
    const expectedTotal = roundToTwoDecimals(totalForPayments);
    if (Math.abs(editPaymentTotal - expectedTotal) >= 0.01) {
      alert(`Per applicare i metodi a tutte le quote, la somma dei metodi deve essere ${formatCurrency(expectedTotal)}.`);
      return;
    }
  }

  if (!isMulti) {
    state.expenses[expenseIndex] = {
      ...existingExpense,
      amount: roundToTwoDecimals(amount),
      activityAt,
      category,
      date,
      paidDate,
      month: getMonthFromDate(date),
      paymentMethod: getPaymentMethodLabel(editPaymentBreakdown),
      paymentBreakdown: normalizePaymentBreakdown(editPaymentBreakdown, amount),
      description,
      ...analytics
    };
  } else {
    const linkedExpenses = getLinkedExpenses(existingExpense);
    const linkedIds = new Set(linkedExpenses.map(expense => expense.id));

    if (applyTextToAll) {
      state.expenses = state.expenses.map(expense => {
        if (!linkedIds.has(expense.id)) return expense;

        return {
          ...expense,
          category,
          activityAt,
          paymentMethod: getPaymentMethodLabel(splitPaymentBreakdownForInstallment(editPaymentBreakdown, expense.amount, getMultiTotalAmount(existingExpense))),
          paymentBreakdown: splitPaymentBreakdownForInstallment(editPaymentBreakdown, expense.amount, getMultiTotalAmount(existingExpense)),
          description,
          ...analytics
        };
      });
    }

    if (redistributeAmount) {
      const totalAmountInput = document.getElementById(`editOriginalAmount-${id}`);
      const totalAmount = Number(totalAmountInput?.value || 0);
      const numberOfInstallments = linkedExpenses.length || 1;
      const baseAmount = Math.floor((totalAmount / numberOfInstallments) * 100) / 100;
      const amounts = Array(numberOfInstallments).fill(baseAmount);
      const remainder = roundToTwoDecimals(totalAmount - baseAmount * numberOfInstallments);
      amounts[numberOfInstallments - 1] = roundToTwoDecimals(amounts[numberOfInstallments - 1] + remainder);

      const amountById = new Map();
      linkedExpenses.forEach((expense, index) => {
        amountById.set(expense.id, amounts[index]);
      });

      state.expenses = state.expenses.map(expense => {
        if (!linkedIds.has(expense.id)) return expense;

        return {
          ...expense,
          amount: amountById.get(expense.id),
          activityAt,
          paymentBreakdown: splitPaymentBreakdownForInstallment(applyTextToAll ? editPaymentBreakdown : getPaymentBreakdown(expense), amountById.get(expense.id), totalAmount),
          paymentMethod: getPaymentMethodLabel(splitPaymentBreakdownForInstallment(applyTextToAll ? editPaymentBreakdown : getPaymentBreakdown(expense), amountById.get(expense.id), totalAmount)),
          originalAmount: roundToTwoDecimals(totalAmount)
        };
      });
    }

    const updatedIndex = state.expenses.findIndex(expense => expense.id === id);
    if (updatedIndex !== -1) {
      state.expenses[updatedIndex] = {
        ...state.expenses[updatedIndex],
        amount: redistributeAmount ? state.expenses[updatedIndex].amount : roundToTwoDecimals(amount),
        activityAt,
        category: applyTextToAll ? state.expenses[updatedIndex].category : category,
        date,
        paidDate,
        month: getMonthFromDate(date),
        paymentMethod: applyTextToAll ? state.expenses[updatedIndex].paymentMethod : getPaymentMethodLabel(normalizePaymentBreakdown(editPaymentBreakdown, amount)),
        paymentBreakdown: applyTextToAll ? state.expenses[updatedIndex].paymentBreakdown : normalizePaymentBreakdown(editPaymentBreakdown, amount),
        description: applyTextToAll ? state.expenses[updatedIndex].description : description,
        ...(applyTextToAll ? {} : analytics),
        originalAmount: redistributeAmount
          ? state.expenses[updatedIndex].originalAmount
          : Number(document.getElementById(`editOriginalAmount-${id}`)?.value || getMultiTotalAmount(existingExpense))
      };
    }
  }

  editingExpenseId = null;
  saveState();
  renderAll();
}

function duplicateExpense(id) {
  const expense = state.expenses.find(item => item.id === id);
  if (!expense) {
    alert("Spesa non trovata.");
    return;
  }

  const today = getTodayDateString();
  const activityAt = new Date().toISOString();
  const duplicatedExpense = {
    ...expense,
    id: createId(),
    createdAt: activityAt,
    activityAt,
    date: today,
    month: getMonthFromDate(today),
    description: expense.description || "Spesa duplicata"
  };

  if (duplicatedExpense.type === "multi") {
    duplicatedExpense.type = "single";
    delete duplicatedExpense.groupId;
    delete duplicatedExpense.originalAmount;
    delete duplicatedExpense.installmentNumber;
    delete duplicatedExpense.installmentTotal;
  }

  state.expenses.push(duplicatedExpense);
  syncExpensesDateRangeWithMonth(duplicatedExpense.month);
  editingExpenseId = duplicatedExpense.id;
  editingReimbursementId = null;

  saveState();
  showView("expensesView");
  renderExpensesList();
}


function deleteExpense(id) {
  const expense = state.expenses.find(item => item.id === id);

  if (expense && expense.type === "multi") {
    const deleteAll = confirm("Questa è una quota di una spesa plurimensile. Vuoi eliminare tutte le quote collegate?");
    if (deleteAll && expense.groupId) {
      state.expenses = state.expenses.filter(item => item.groupId !== expense.groupId);
    } else {
      state.expenses = state.expenses.filter(item => item.id !== id);
    }
  } else {
    state.expenses = state.expenses.filter(expense => expense.id !== id);
  }

  saveState();
  renderAll();
}

function saveThresholds(event) {
  event.preventDefault();

  document.querySelectorAll("[data-category-limit]").forEach(input => {
    const category = input.dataset.categoryLimit;
    state.thresholds.categoryLimits[category] = Number(input.value || 0);
  });

  syncTotalLimitWithCategories();
  saveState();
  showView("dashboardView");
  renderAll();
}

function addCategory(event) {
  event.preventDefault();

  const input = document.getElementById("newCategoryName");
  const name = input.value.trim();

  if (!name) {
    alert("Inserisci il nome della categoria.");
    return;
  }

  if (state.categories.some(category => category.toLowerCase() === name.toLowerCase())) {
    alert("Questa categoria esiste già.");
    return;
  }

  state.categories.push(name);
  state.thresholds.categoryLimits[name] = 0;
  if (!state.categorySettings) state.categorySettings = {};
  const maxOrder = state.categories.reduce((highest, category) => {
    return Math.max(highest, Number(state.categorySettings?.[category]?.order || 0));
  }, 0);
  state.categorySettings[name] = normalizeCategorySettings({
    ...getDefaultCategorySettings(name),
    order: maxOrder + 10
  }, name);
  sortCategoriesByOrder();
  syncTotalLimitWithCategories();
  input.value = "";
  openCategoryPanels.add(name);

  saveState();
  renderAll();
}

function renameCategory(oldName) {
  const inputs = [...document.querySelectorAll("[data-category-old-name]")];
  const input = inputs.find(element => element.dataset.categoryOldName === oldName);

  if (!input) return;

  const newName = input.value.trim();

  if (!newName) {
    alert("Il nome della categoria non può essere vuoto.");
    renderAll();
    return;
  }

  if (newName !== oldName && state.categories.some(category => category.toLowerCase() === newName.toLowerCase())) {
    alert("Esiste già una categoria con questo nome.");
    renderAll();
    return;
  }

  state.categories = state.categories.map(category => category === oldName ? newName : category);

  state.expenses = state.expenses.map(expense => ({
    ...expense,
    category: expense.category === oldName ? newName : expense.category
  }));

  if (!state.categorySettings) state.categorySettings = {};
  state.thresholds.categoryLimits[newName] = state.thresholds.categoryLimits[oldName] || 0;
  state.categorySettings[newName] = state.categorySettings[oldName] || getDefaultCategorySettings(newName);

  if (newName !== oldName) {
    delete state.thresholds.categoryLimits[oldName];
    delete state.categorySettings[oldName];
  }

  syncTotalLimitWithCategories();
  saveState();
  renderAll();
}

function deleteCategory(categoryName) {
  const used = state.expenses.some(expense => expense.category === categoryName);

  if (used) {
    alert("Non puoi eliminare una categoria già usata da una o più spese. Puoi però rinominarla.");
    return;
  }

  const confirmed = confirm(`Vuoi eliminare la categoria "${categoryName}"?`);
  if (!confirmed) return;

  state.categories = state.categories.filter(category => category !== categoryName);
  delete state.thresholds.categoryLimits[categoryName];
  if (!state.categorySettings) state.categorySettings = {};
  delete state.categorySettings[categoryName];
  openCategoryPanels.delete(categoryName);
  syncTotalLimitWithCategories();

  saveState();
  renderAll();
}

function showView(viewId, options = {}) {
  if (viewId === "dashboardView") {
    state.selectedMonth = getCurrentMonth();
  }

  if (viewId === "addView") {
    setDefaultDate();
    applyCategoryDefaultSplit({ forceDefault: true });
  }

  if (viewId === "expensesView" && !options.preserveExpenseFilters) {
    resetExpenseCategoryFilterToAll();
  }

  document.querySelectorAll(".view").forEach(view => {
    view.classList.remove("active");
  });

  document.getElementById(viewId).classList.add("active");
  window.scrollTo({ top: 0, behavior: "instant" });

  document.querySelectorAll(".bottom-nav button").forEach(button => {
    button.classList.toggle("active", button.dataset.view === viewId);
  });

  if (viewId === "dashboardView") {
    renderDashboard();
    saveState();
  }

  if (viewId === "expensesView") {
    renderExpensesList();
  }

  if (viewId === "reportView") {
    resetMultiReportCategoryFilterToAll();
    renderReport();
    renderMultiReport();
  }

  if (viewId === "familyBudgetView") {
    renderFamilyBudget();
    showIncomeReminderIfNeeded();
  }
}


function exportCsv() {
  const expenses = filterByExpenseDescriptionSearch(filterBySelectedExpenseCategories(
    getExpensesForDateRange(state.selectedExpensesDateFrom, state.selectedExpensesDateTo)
  ));

  const genericReimbursements = filterByExpenseDescriptionSearch(filterBySelectedExpenseCategories(
    getGenericReimbursementsForDateRange(state.selectedExpensesDateFrom, state.selectedExpensesDateTo)
  ));

  if (expenses.length === 0 && genericReimbursements.length === 0) {
    alert("Non ci sono spese o rimborsi da esportare per il periodo selezionato.");
    return;
  }

  const header = [
    "Data",
    "Data pagamento",
    "Mese",
    "Categoria",
    "Metodo pagamento",
    "Descrizione",
    "Importo",
    "Budget",
    "Voucher",
    "Metodi pagamento",
    "Rileva budget",
    "Fornitore",
    "Tipo spesa",
    "Ricorrenza",
    "Risparmiabile",
    "Tag",
    "Risparmio stimato",
    "Tipo",
    "Quota"
  ];

  const rows = expenses.map(expense => {
    const analytics = normalizeExpenseAnalytics(expense);
    return [
      expense.date,
      expense.paidDate || expense.date,
      expense.month,
      expense.category,
      expense.paymentMethod,
      expense.description,
      expense.amount,
      getBudgetRelevantAmount(expense),
      getVoucherAmount(expense),
      getPaymentBreakdown(expense).map(row => `${row.method} ${formatCurrency(row.amount)}`).join(" | "),
      getBudgetRelevantAmount(expense) > 0 ? "Sì" : "No",
      analytics.merchant,
      analytics.needType,
      analytics.recurrenceType,
      analytics.savingPotential,
      getTagsText(analytics.tags),
      roundToTwoDecimals(getBudgetRelevantAmount(expense) * getSavingPotentialRate(expense)),
      expense.type === "multi" ? "Plurimensile" : "Singola",
      expense.type === "multi" ? `${expense.installmentNumber}/${expense.installmentTotal}` : ""
    ];
  });

  const genericReimbursementRows = genericReimbursements.map(reimbursement => [
    reimbursement.date,
    reimbursement.paidDate || reimbursement.date,
    reimbursement.month,
    reimbursement.category,
    "Rimborso generico",
    reimbursement.description,
    -Math.abs(Number(reimbursement.amount || 0)),
    -Math.abs(Number(reimbursement.amount || 0)),
    0,
    "Rimborso generico",
    "Riduce budget",
    "",
    "",
    "",
    "",
    "",
    0,
    "Rimborso generico",
    ""
  ]);

  rows.push(...genericReimbursementRows);

  const csv = [header, ...rows]
    .map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(";"))
    .join("\n");

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const fileFrom = state.selectedExpensesDateFrom || "inizio";
  const fileTo = state.selectedExpensesDateTo || "fine";

  const link = document.createElement("a");
  link.href = url;
  link.download = `spese-${fileFrom}-${fileTo}.csv`;
  link.click();

  URL.revokeObjectURL(url);
}


function createBackupPayload() {
  return {
    app: "spese-pwa-locale",
    version: 4,
    exportedAt: new Date().toISOString(),
    data: state,
    analytics: createAnalyticsSnapshot()
  };
}

function getBackupTimestamp(backup) {
  const timestamp = Date.parse(backup?.exportedAt || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function getBackupState(backup) {
  return backup?.data || backup;
}

function isValidBackup(backup) {
  const backupState = getBackupState(backup);
  return Boolean(backupState && Array.isArray(backupState.expenses));
}

function getBackupStatus() {
  const saved = localStorage.getItem(BACKUP_STATUS_KEY);
  if (!saved) {
    return {
      localSavedAt: "",
      driveSavedAt: "",
      driveCheckedAt: "",
      driveError: ""
    };
  }

  try {
    return {
      localSavedAt: "",
      driveSavedAt: "",
      driveCheckedAt: "",
      driveError: "",
      ...JSON.parse(saved)
    };
  } catch {
    return {
      localSavedAt: "",
      driveSavedAt: "",
      driveCheckedAt: "",
      driveError: ""
    };
  }
}

function updateBackupStatus(patch) {
  localStorage.setItem(BACKUP_STATUS_KEY, JSON.stringify({
    ...getBackupStatus(),
    ...patch
  }));
  renderBackupStatus();
}

function formatBackupDate(value) {
  if (!value) return "Mai";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Non disponibile";
  return date.toLocaleString("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function renderBackupStatus() {
  const container = document.getElementById("backupStatusPanel");
  if (!container) return;

  const status = getBackupStatus();
  container.innerHTML = `
    <div class="backup-status-row ok">
      <span>Ultimo backup locale</span>
      <strong>${escapeHtml(formatBackupDate(status.localSavedAt))}</strong>
    </div>
    <div class="backup-status-row ${status.driveSavedAt ? "ok" : "warning"}">
      <span>Ultimo backup Google Drive</span>
      <strong>${escapeHtml(formatBackupDate(status.driveSavedAt))}</strong>
    </div>
    <div class="backup-status-row">
      <span>Ultimo controllo Drive</span>
      <strong>${escapeHtml(formatBackupDate(status.driveCheckedAt))}</strong>
    </div>
    ${status.driveError ? `
      <div class="backup-status-row warning">
        <span>Ultimo errore Drive</span>
        <strong>${escapeHtml(status.driveError)}</strong>
      </div>
    ` : ""}
  `;
}

function saveLocalBackupSnapshot(backup) {
  localStorage.setItem(LOCAL_BACKUP_KEY, JSON.stringify(backup));
  updateBackupStatus({ localSavedAt: backup.exportedAt || new Date().toISOString() });
}

function getLocalBackupSnapshot() {
  const saved = localStorage.getItem(LOCAL_BACKUP_KEY);
  if (!saved) return null;

  try {
    const parsed = JSON.parse(saved);
    return isValidBackup(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function downloadBackupJson(backup) {
  const json = JSON.stringify(backup, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `backup-spese-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();

  URL.revokeObjectURL(url);
}

function exportJsonBackup(markDailyBackup = true) {
  if (markDailyBackup) {
    state.lastBackupDate = getTodayDateString();
    saveState();
  }

  const backup = createBackupPayload();
  saveLocalBackupSnapshot(backup);
  downloadBackupJson(backup);
  return backup;
}

function waitForGoogleIdentityServices() {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();

    const check = () => {
      if (window.google && google.accounts && google.accounts.oauth2) {
        resolve();
        return;
      }

      if (Date.now() - startedAt > 8000) {
        reject(new Error("Servizi Google non disponibili. Controlla la connessione e riprova."));
        return;
      }

      window.setTimeout(check, 100);
    };

    check();
  });
}

async function getGoogleDriveAccessToken() {
  if (googleDriveAccessToken && Date.now() < googleDriveTokenExpiresAt - 60000) {
    return googleDriveAccessToken;
  }

  await waitForGoogleIdentityServices();

  return new Promise((resolve, reject) => {
    googleDriveTokenClient = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GOOGLE_DRIVE_SCOPE,
      callback: response => {
        if (response.error) {
          reject(new Error("Accesso a Google Drive non completato."));
          return;
        }

        googleDriveAccessToken = response.access_token;
        googleDriveTokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
        resolve(googleDriveAccessToken);
      }
    });

    googleDriveTokenClient.requestAccessToken({
      prompt: googleDriveAccessToken ? "" : "consent"
    });
  });
}

async function googleDriveFetch(url, options = {}) {
  const token = await getGoogleDriveAccessToken();
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });

  if (!response.ok) {
    const message = await response.text().catch(() => "");
    throw new Error(message || `Errore Google Drive (${response.status}).`);
  }

  return response;
}

function escapeDriveQueryValue(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

async function findGoogleDriveBackupFile() {
  const query = encodeURIComponent(`name='${escapeDriveQueryValue(GOOGLE_DRIVE_BACKUP_FILE_NAME)}' and trashed=false`);
  const fields = encodeURIComponent("files(id,name,modifiedTime)");
  const response = await googleDriveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&spaces=drive&fields=${fields}&orderBy=modifiedTime desc&pageSize=1`
  );
  const data = await response.json();
  return Array.isArray(data.files) && data.files.length > 0 ? data.files[0] : null;
}

async function createGoogleDriveBackupFile(json) {
  const metadata = {
    name: GOOGLE_DRIVE_BACKUP_FILE_NAME,
    mimeType: "application/json"
  };
  const boundary = "spese-pwa-backup-boundary";
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    json,
    `--${boundary}--`
  ].join("\r\n");

  await googleDriveFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime", {
    method: "POST",
    headers: {
      "Content-Type": `multipart/related; boundary=${boundary}`
    },
    body
  });
}

async function updateGoogleDriveBackupFile(fileId, json) {
  await googleDriveFetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,modifiedTime`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json; charset=UTF-8"
    },
    body: json
  });
}

async function saveBackupToGoogleDrive(backup) {
  const json = JSON.stringify(backup, null, 2);
  const existingFile = await findGoogleDriveBackupFile();

  if (existingFile) {
    await updateGoogleDriveBackupFile(existingFile.id, json);
  } else {
    await createGoogleDriveBackupFile(json);
  }

  updateBackupStatus({
    driveSavedAt: backup.exportedAt || new Date().toISOString(),
    driveCheckedAt: new Date().toISOString(),
    driveError: ""
  });
}

async function exportJsonBackupToGoogleDrive() {
  try {
    state.lastBackupDate = getTodayDateString();
    saveState();

    const backup = createBackupPayload();
    saveLocalBackupSnapshot(backup);
    await saveBackupToGoogleDrive(backup);

    closeDailyBackupReminder();
    await appAlert("Backup salvato su Google Drive.", "Backup completato");
  } catch (error) {
    const message = error.message || "Non riesco a salvare il backup su Google Drive.";
    updateBackupStatus({
      driveCheckedAt: new Date().toISOString(),
      driveError: message
    });
    await appAlert(message, "Backup Drive non riuscito");
  }
}

async function exportJsonBackupLocalAndDrive({ goHome = false, showSuccess = true } = {}) {
  const backup = exportJsonBackup(true);
  let driveSaved = false;
  let driveError = "";

  try {
    await saveBackupToGoogleDrive(backup);
    driveSaved = true;
  } catch (error) {
    driveError = error.message || "Non riesco a salvare il backup su Google Drive.";
    updateBackupStatus({
      driveCheckedAt: new Date().toISOString(),
      driveError
    });
  }

  closeDailyBackupReminder();

  if (goHome) {
    showView("dashboardView");
  }

  if (driveSaved && showSuccess) {
    await appAlert("Backup JSON locale creato e backup salvato su Google Drive.", "Backup completato");
  }

  if (!driveSaved) {
    await appAlert(`Backup JSON locale creato.\nBackup Google Drive non riuscito: ${driveError}`, "Backup parziale");
  }
}

async function getGoogleDriveBackupSnapshot() {
  const existingFile = await findGoogleDriveBackupFile();
  if (!existingFile) return null;

  const response = await googleDriveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(existingFile.id)}?alt=media`);
  const parsed = await response.json();
  updateBackupStatus({
    driveCheckedAt: new Date().toISOString(),
    driveError: ""
  });
  return isValidBackup(parsed) ? parsed : null;
}

function restoreBackup(backup) {
  state = migrateState(getBackupState(backup));
  saveState();
  saveLocalBackupSnapshot(backup);
  renderAll();
  showView("dashboardView");
}

function getBackupSourceLabel(source) {
  return source === "drive" ? "Google Drive" : "locale";
}

async function importJsonBackupFromGoogleDrive() {
  try {
    const localBackup = getLocalBackupSnapshot();
    let driveBackup = null;
    let driveError = "";

    try {
      driveBackup = await getGoogleDriveBackupSnapshot();
    } catch (error) {
      driveError = error.message || "Non riesco a leggere il backup su Google Drive.";
    }

    const candidates = [
      localBackup ? { source: "locale", backup: localBackup } : null,
      driveBackup ? { source: "drive", backup: driveBackup } : null
    ].filter(Boolean);

    if (candidates.length === 0) {
      await appAlert(driveError || "Non ho trovato backup locali o su Google Drive.", "Nessun backup trovato");
      return;
    }

    const newest = candidates.sort((a, b) => getBackupTimestamp(b.backup) - getBackupTimestamp(a.backup))[0];
    const dateLabel = newest.backup.exportedAt
      ? new Date(newest.backup.exportedAt).toLocaleString("it-IT")
      : "data non disponibile";

    const confirmed = await appConfirm(`Vuoi ripristinare il backup più recente (${getBackupSourceLabel(newest.source)}, ${dateLabel})?\nI dati attuali verranno sostituiti.`, "Ripristino backup");
    if (!confirmed) return;

    restoreBackup(newest.backup);
    await appAlert(`Backup ripristinato dalla copia ${getBackupSourceLabel(newest.source)}.${driveError ? `\nNota: ${driveError}` : ""}`, "Ripristino completato");
  } catch (error) {
    await appAlert(error.message || "Non riesco a ripristinare il backup.", "Ripristino non riuscito");
  }
}

async function verifyGoogleDriveBackup() {
  try {
    const backup = await getGoogleDriveBackupSnapshot();
    updateBackupStatus({
      driveCheckedAt: new Date().toISOString(),
      driveError: ""
    });

    if (backup) {
      await appAlert(`Connessione Google Drive riuscita.\nBackup trovato: ${formatBackupDate(backup.exportedAt)}`, "Google Drive OK");
    } else {
      await appAlert("Connessione Google Drive riuscita, ma non ho trovato un backup salvato.", "Google Drive OK");
    }
  } catch (error) {
    const message = error.message || "Non riesco a verificare Google Drive.";
    updateBackupStatus({
      driveCheckedAt: new Date().toISOString(),
      driveError: message
    });
    await appAlert(message, "Verifica Drive non riuscita");
  }
}

function shouldShowDailyBackupReminder() {
  return state.lastBackupDate !== getTodayDateString();
}

function showDailyBackupReminderIfNeeded() {
  const modal = document.getElementById("dailyBackupModal");
  if (!modal) return;

  if (shouldShowDailyBackupReminder()) {
    modal.classList.remove("hidden");
  } else {
    modal.classList.add("hidden");
  }
}

function closeDailyBackupReminder() {
  const modal = document.getElementById("dailyBackupModal");
  if (modal) modal.classList.add("hidden");
}

function shouldShowIncomeReminder() {
  const currentMonth = getCurrentMonth();
  const hasIncomeThisMonth = state.incomes.some(income => income.month === currentMonth);
  return !hasIncomeThisMonth && state.lastIncomeReminderDismissedMonth !== currentMonth;
}

function showIncomeReminderIfNeeded() {
  const modal = document.getElementById("incomeReminderModal");
  if (!modal) return;

  if (shouldShowIncomeReminder()) {
    const label = document.getElementById("incomeReminderMonthLabel");
    if (label) label.textContent = getMonthLabel(getCurrentMonth());
    modal.classList.remove("hidden");
  } else {
    modal.classList.add("hidden");
  }
}

function closeIncomeReminder() {
  state.lastIncomeReminderDismissedMonth = getCurrentMonth();
  saveState();
  const modal = document.getElementById("incomeReminderModal");
  if (modal) modal.classList.add("hidden");
}

function goToIncomeFormFromReminder() {
  const modal = document.getElementById("incomeReminderModal");
  if (modal) modal.classList.add("hidden");

  const panel = document.querySelector(".family-income-panel");
  if (panel) panel.open = true;

  const monthInput = document.getElementById("incomeMonth");
  if (monthInput) monthInput.value = getCurrentMonth();
  renderMonthPickerButton("incomeMonthButton", getCurrentMonth());

  const descriptionInput = document.getElementById("incomeDescription");
  if (descriptionInput) descriptionInput.focus();
}

async function exportDailyBackupAndGoHome() {
  await exportJsonBackupLocalAndDrive({ goHome: true, showSuccess: false });
}

function importJsonBackup(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();

  reader.onload = () => {
    (async () => {
      try {
      const parsed = JSON.parse(reader.result);

      if (!isValidBackup(parsed)) {
        await appAlert("Il file selezionato non sembra essere un backup valido.", "Backup non valido");
        event.target.value = "";
        return;
      }

      saveLocalBackupSnapshot(parsed);

      let driveBackup = null;
      let driveError = "";

      try {
        driveBackup = await getGoogleDriveBackupSnapshot();
      } catch (error) {
        driveError = error.message || "Non riesco a leggere il backup su Google Drive.";
      }

      const candidates = [
        { source: "locale", backup: parsed },
        driveBackup ? { source: "drive", backup: driveBackup } : null
      ].filter(Boolean);
      const newest = candidates.sort((a, b) => getBackupTimestamp(b.backup) - getBackupTimestamp(a.backup))[0];
      const dateLabel = newest.backup.exportedAt
        ? new Date(newest.backup.exportedAt).toLocaleString("it-IT")
        : "data non disponibile";

      const confirmed = await appConfirm(
        `Vuoi ripristinare il backup più recente (${getBackupSourceLabel(newest.source)}, ${dateLabel})?\nI dati attuali verranno sostituiti.`,
        "Ripristino backup"
      );

      if (!confirmed) {
        event.target.value = "";
        return;
      }

      restoreBackup(newest.backup);
      event.target.value = "";
      await appAlert(`Backup ripristinato dalla copia ${getBackupSourceLabel(newest.source)}.${driveError ? `\nNota: ${driveError}` : ""}`, "Ripristino completato");
    } catch (error) {
      await appAlert(error.message || "Non riesco a leggere il file JSON selezionato.", "Ripristino non riuscito");
      event.target.value = "";
    }
    })();
  };

  reader.readAsText(file);
}

function resetData() {
  const confirmed = confirm("Vuoi davvero cancellare tutte le spese, soglie e categorie?");
  if (!confirmed) return;

  localStorage.removeItem(STORAGE_KEY);
  state = structuredClone(initialState);
  renderAll();
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  let refreshing = false;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  navigator.serviceWorker.register("service-worker.js").then(registration => {
    registration.update();

    registration.addEventListener("updatefound", () => {
      const newWorker = registration.installing;
      if (!newWorker) return;

      newWorker.addEventListener("statechange", () => {
        if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
          newWorker.postMessage({ type: "SKIP_WAITING" });
        }
      });
    });
  });
}

function roundToTwoDecimals(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttributeForHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Escape per valori inseriti in stringhe JS dentro attributi HTML, es.
// onclick="fn('VALORE')". Servono ENTRAMBI i livelli: prima l'escape della
// stringa JS (backslash, apici, a-capo), poi l'escape dell'attributo HTML
// (&, <, >, ") — senza il secondo, un valore contenente " chiuderebbe
// l'attributo e permetterebbe di iniettare altri attributi/handler.
function escapeAttribute(value) {
  const jsEscaped = String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");
  return escapeAttributeForHtml(jsEscaped);
}

function cssEscape(value) {
  if (window.CSS && CSS.escape) {
    return CSS.escape(value);
  }

  return String(value).replaceAll('"', '\\"');
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  deferredPrompt = event;
  document.getElementById("installButton").classList.remove("hidden");
});

document.getElementById("installButton").addEventListener("click", async () => {
  if (!deferredPrompt) return;

  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  document.getElementById("installButton").classList.add("hidden");
});

document.querySelectorAll(".bottom-nav button").forEach(button => {
  button.addEventListener("click", () => showView(button.dataset.view));
});

document.getElementById("expenseForm").addEventListener("submit", addExpense);

const competenceDateInput = document.getElementById("date");
if (competenceDateInput) {
  competenceDateInput.addEventListener("change", syncPaidDateWithCompetenceDate);
}

const addPaymentMethodButton = document.getElementById("addPaymentMethodButton");
if (addPaymentMethodButton) {
  addPaymentMethodButton.addEventListener("click", showPaymentSplitModeFromSingle);
}

const addPaymentSplitRowButton = document.getElementById("addPaymentSplitRowButton");
if (addPaymentSplitRowButton) {
  addPaymentSplitRowButton.addEventListener("click", addPaymentSplitRow);
}

const amountInputForPaymentSplit = document.getElementById("amount");
if (amountInputForPaymentSplit) {
  amountInputForPaymentSplit.addEventListener("change", () => {
    if (!isPaymentSplitModeActive()) return;

    syncPaymentSplitRowsFromDom();
    if (paymentSplitRows.length === 1 && !paymentSplitRows[0].amount) {
      paymentSplitRows[0].amount = amountInputForPaymentSplit.value;
      renderPaymentSplitRows();
    }
  });
}

const expenseCategorySelect = document.getElementById("category");
if (expenseCategorySelect) {
  expenseCategorySelect.addEventListener("change", () => applyCategoryDefaultSplit({ forceDefault: true }));
}


const thresholdForm = document.getElementById("thresholdForm");
if (thresholdForm) {
  thresholdForm.addEventListener("submit", saveThresholds);
}
document.getElementById("categoryForm").addEventListener("submit", addCategory);
document.getElementById("exportCsvButton").addEventListener("click", exportCsv);
document.getElementById("resetDataButton").addEventListener("click", resetData);
document.getElementById("exportJsonButton").addEventListener("click", () => exportJsonBackupLocalAndDrive());
document.getElementById("importJsonInput").addEventListener("change", importJsonBackup);

const exportDriveButton = document.getElementById("exportDriveButton");
if (exportDriveButton) {
  exportDriveButton.addEventListener("click", exportJsonBackupToGoogleDrive);
}

const importDriveButton = document.getElementById("importDriveButton");
if (importDriveButton) {
  importDriveButton.addEventListener("click", importJsonBackupFromGoogleDrive);
}

const verifyDriveButton = document.getElementById("verifyDriveButton");
if (verifyDriveButton) {
  verifyDriveButton.addEventListener("click", verifyGoogleDriveBackup);
}

const dailyBackupExportButton = document.getElementById("dailyBackupExportButton");
if (dailyBackupExportButton) {
  dailyBackupExportButton.addEventListener("click", exportDailyBackupAndGoHome);
}

const dailyBackupLaterButton = document.getElementById("dailyBackupLaterButton");
if (dailyBackupLaterButton) {
  dailyBackupLaterButton.addEventListener("click", closeDailyBackupReminder);
}

const incomeReminderAddButton = document.getElementById("incomeReminderAddButton");
if (incomeReminderAddButton) {
  incomeReminderAddButton.addEventListener("click", goToIncomeFormFromReminder);
}

const incomeReminderLaterButton = document.getElementById("incomeReminderLaterButton");
if (incomeReminderLaterButton) {
  incomeReminderLaterButton.addEventListener("click", closeIncomeReminder);
}
const homeMonthSelect = document.getElementById("homeMonthSelect");
if (homeMonthSelect) {
  homeMonthSelect.addEventListener("change", event => {
    state.selectedMonth = event.target.value;
    saveState();
    renderDashboard();
  });
}
const homeMonthPickerButton = document.getElementById("homeMonthPickerButton");
if (homeMonthPickerButton) {
  homeMonthPickerButton.addEventListener("click", () => {
    showMonthPicker({
      title: "Mese da visualizzare",
      selectedMonth: state.selectedMonth || getCurrentMonth(),
      onSelect: month => {
        state.selectedMonth = month;
        saveState();
        renderDashboard();
      }
    });
  });
}
const multiReportReferenceMonth = document.getElementById("multiReportReferenceMonth");
if (multiReportReferenceMonth) {
  multiReportReferenceMonth.addEventListener("change", event => {
    state.selectedMultiReportReferenceMonth = event.target.value || getCurrentMonth();
    saveState();
    renderMultiReport();
  });
}
const multiReportReferenceMonthButton = document.getElementById("multiReportReferenceMonthButton");
if (multiReportReferenceMonthButton) {
  multiReportReferenceMonthButton.addEventListener("click", () => {
    showMonthPicker({
      title: "Mese di riferimento",
      selectedMonth: state.selectedMultiReportReferenceMonth || getCurrentMonth(),
      onSelect: month => {
        state.selectedMultiReportReferenceMonth = month;
        saveState();
        renderMultiReport();
      }
    });
  });
}
const multiReportMonthsBefore = document.getElementById("multiReportMonthsBefore");
if (multiReportMonthsBefore) {
  multiReportMonthsBefore.addEventListener("change", event => {
    state.selectedMultiReportMonthsBefore = Number(event.target.value || 0);
    saveState();
    renderMultiReport();
  });
}

const multiReportMonthsAfter = document.getElementById("multiReportMonthsAfter");
if (multiReportMonthsAfter) {
  multiReportMonthsAfter.addEventListener("change", event => {
    state.selectedMultiReportMonthsAfter = Number(event.target.value || 0);
    saveState();
    renderMultiReport();
  });
}

const multiReportCurrentButton = document.getElementById("multiReportCurrentButton");
if (multiReportCurrentButton) {
  multiReportCurrentButton.addEventListener("click", () => {
    setMultiReportPreset(1);
  });
}

document.querySelectorAll("[data-report-preset]").forEach(button => {
  button.addEventListener("click", () => {
    setMultiReportPreset(Number(button.dataset.reportPreset));
  });
});

const multiReportMonthDetail = document.getElementById("multiReportMonthDetail");
if (multiReportMonthDetail) {
  multiReportMonthDetail.addEventListener("click", handleMultiReportDetailClick);
}

const multiReportTableContainer = document.getElementById("multiReportTable");
if (multiReportTableContainer) {
  multiReportTableContainer.addEventListener("click", event => {
    const button = event.target.closest("[data-detail-action]");
    if (!button) return;
    handleMultiReportDetailClick(event);
    const detail = document.getElementById("multiReportMonthDetail");
    if (detail && typeof detail.scrollIntoView === "function") {
      detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
}

const multiReportMetricSelect = document.getElementById("multiReportMetricSelect");
if (multiReportMetricSelect) {
  multiReportMetricSelect.addEventListener("change", event => {
    state.selectedMultiReportMetric = event.target.value;
    saveState();
    renderMultiReport();
  });
}

const multiReportExcludeVoucherToggle = document.getElementById("multiReportExcludeVoucherToggle");
if (multiReportExcludeVoucherToggle) {
  multiReportExcludeVoucherToggle.addEventListener("change", event => {
    state.multiReportExcludeVoucher = event.target.checked;
    saveState();
    renderMultiReport();
  });
}

const multiReportPercentageToggle = document.getElementById("multiReportPercentageToggle");
if (multiReportPercentageToggle) {
  multiReportPercentageToggle.addEventListener("change", event => {
    state.multiReportPercentageView = event.target.checked;
    saveState();
    renderMultiReport();
  });
}
const expensesMonthSelect = document.getElementById("expensesMonthSelect");
if (expensesMonthSelect) {
  expensesMonthSelect.addEventListener("change", event => {
    if (event.target.value === "__custom__") return;
    syncExpensesDateRangeWithMonth(event.target.value);
    saveState();
    renderExpensesList();
  });
}
const expensesMonthPickerButton = document.getElementById("expensesMonthPickerButton");
if (expensesMonthPickerButton) {
  expensesMonthPickerButton.addEventListener("click", () => {
    showMonthPicker({
      title: "Selezione rapida mese",
      selectedMonth: state.selectedExpensesMonth || getCurrentMonth(),
      onSelect: month => {
        syncExpensesDateRangeWithMonth(month);
        saveState();
        renderExpensesList();
      }
    });
  });
}

const applyExpensesPeriodButton = document.getElementById("applyExpensesPeriodButton");
if (applyExpensesPeriodButton) {
  applyExpensesPeriodButton.addEventListener("click", () => {
    const fromInput = document.getElementById("expensesDateFrom");
    const toInput = document.getElementById("expensesDateTo");

    state.selectedExpensesDateFrom = fromInput ? fromInput.value : "";
    state.selectedExpensesDateTo = toInput ? toInput.value : "";

    if (state.selectedExpensesDateFrom && state.selectedExpensesDateTo && state.selectedExpensesDateFrom > state.selectedExpensesDateTo) {
      alert("La data iniziale non può essere successiva alla data finale.");
      renderExpensesList();
      return;
    }

    if (state.selectedExpensesDateFrom && state.selectedExpensesDateTo && getMonthFromDate(state.selectedExpensesDateFrom) === getMonthFromDate(state.selectedExpensesDateTo)) {
      state.selectedExpensesMonth = getMonthFromDate(state.selectedExpensesDateFrom);
    }

    saveState();
    renderExpensesList();
  });
}

const currentExpensesMonthButton = document.getElementById("currentExpensesMonthButton");
if (currentExpensesMonthButton) {
  currentExpensesMonthButton.addEventListener("click", () => {
    syncExpensesDateRangeWithMonth(getCurrentMonth());
    saveState();
    renderExpensesList();
  });
}

const selectAllExpenseCategoriesButton = document.getElementById("selectAllExpenseCategoriesButton");
if (selectAllExpenseCategoriesButton) {
  selectAllExpenseCategoriesButton.addEventListener("click", selectAllExpenseCategories);
}

const selectNoExpenseCategoriesButton = document.getElementById("selectNoExpenseCategoriesButton");
if (selectNoExpenseCategoriesButton) {
  selectNoExpenseCategoriesButton.addEventListener("click", selectNoExpenseCategories);
}

const applyExpenseDescriptionSearchButton = document.getElementById("applyExpenseDescriptionSearchButton");
if (applyExpenseDescriptionSearchButton) {
  applyExpenseDescriptionSearchButton.addEventListener("click", applyExpenseDescriptionSearch);
}

const clearExpenseDescriptionSearchButton = document.getElementById("clearExpenseDescriptionSearchButton");
if (clearExpenseDescriptionSearchButton) {
  clearExpenseDescriptionSearchButton.addEventListener("click", clearExpenseDescriptionSearch);
}

const expenseDescriptionSearchInput = document.getElementById("expenseDescriptionSearchInput");
if (expenseDescriptionSearchInput) {
  expenseDescriptionSearchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyExpenseDescriptionSearch();
    }
  });
}

const selectAllMultiReportCategoriesButton = document.getElementById("selectAllMultiReportCategoriesButton");
if (selectAllMultiReportCategoriesButton) {
  selectAllMultiReportCategoriesButton.addEventListener("click", selectAllMultiReportCategories);
}

const selectNoMultiReportCategoriesButton = document.getElementById("selectNoMultiReportCategoriesButton");
if (selectNoMultiReportCategoriesButton) {
  selectNoMultiReportCategoriesButton.addEventListener("click", selectNoMultiReportCategories);
}



const familyIncomeForm = document.getElementById("familyIncomeForm");
if (familyIncomeForm) {
  familyIncomeForm.addEventListener("submit", saveFamilyIncome);
}

const cancelIncomeEditButton = document.getElementById("cancelIncomeEditButton");
if (cancelIncomeEditButton) {
  cancelIncomeEditButton.addEventListener("click", resetFamilyIncomeForm);
}

const familyBudgetReferenceMonth = document.getElementById("familyBudgetReferenceMonth");
if (familyBudgetReferenceMonth) {
  familyBudgetReferenceMonth.addEventListener("change", event => {
    state.selectedFamilyBudgetReferenceMonth = event.target.value || getCurrentMonth();
    saveState();
    resetFamilyIncomeForm();
    renderFamilyBudget();
  });
}
const familyBudgetReferenceMonthButton = document.getElementById("familyBudgetReferenceMonthButton");
if (familyBudgetReferenceMonthButton) {
  familyBudgetReferenceMonthButton.addEventListener("click", () => {
    showMonthPicker({
      title: "Mese di riferimento",
      selectedMonth: state.selectedFamilyBudgetReferenceMonth || getCurrentMonth(),
      onSelect: month => {
        state.selectedFamilyBudgetReferenceMonth = month;
        saveState();
        resetFamilyIncomeForm();
        renderFamilyBudget();
      }
    });
  });
}

const familyBudgetMonthsBefore = document.getElementById("familyBudgetMonthsBefore");
if (familyBudgetMonthsBefore) {
  familyBudgetMonthsBefore.addEventListener("change", event => {
    state.selectedFamilyBudgetMonthsBefore = Number(event.target.value || 0);
    saveState();
    renderFamilyBudget();
  });
}

const familyBudgetMonthsAfter = document.getElementById("familyBudgetMonthsAfter");
if (familyBudgetMonthsAfter) {
  familyBudgetMonthsAfter.addEventListener("change", event => {
    state.selectedFamilyBudgetMonthsAfter = Number(event.target.value || 0);
    saveState();
    renderFamilyBudget();
  });
}

const familyBudgetCurrentButton = document.getElementById("familyBudgetCurrentButton");
if (familyBudgetCurrentButton) {
  familyBudgetCurrentButton.addEventListener("click", () => {
    state.selectedFamilyBudgetReferenceMonth = getCurrentMonth();
    state.selectedFamilyBudgetMonthsBefore = 0;
    state.selectedFamilyBudgetMonthsAfter = 0;
    saveState();
    resetFamilyIncomeForm();
    renderFamilyBudget();
  });
}

const incomeMonthButton = document.getElementById("incomeMonthButton");
if (incomeMonthButton) {
  incomeMonthButton.addEventListener("click", () => {
    const input = document.getElementById("incomeMonth");
    showMonthPicker({
      title: "Mese entrata",
      selectedMonth: input?.value || state.selectedFamilyBudgetReferenceMonth || getCurrentMonth(),
      onSelect: month => {
        if (input) input.value = month;
        renderMonthPickerButton("incomeMonthButton", month);
      }
    });
  });
}

const categoryTrendSelect = document.getElementById("categoryTrendSelect");
if (categoryTrendSelect) {
  categoryTrendSelect.addEventListener("change", () => {
    renderCategoryTrendPanel(state.selectedReportMonth || getCurrentMonth());
  });
}

const prevMonthButton = document.getElementById("prevMonthButton");
if (prevMonthButton) {
  prevMonthButton.addEventListener("click", () => shiftSelectedMonth(-1));
}

const nextMonthButton = document.getElementById("nextMonthButton");
if (nextMonthButton) {
  nextMonthButton.addEventListener("click", () => shiftSelectedMonth(1));
}

document.getElementById("isMultiMonth").addEventListener("change", event => {
  document.getElementById("multiMonthOptions").classList.toggle("hidden", !event.target.checked);
  if (event.target.checked) {
    applyCategoryDefaultSplit();
  } else {
    const hint = document.getElementById("categorySplitHint");
    if (hint) hint.textContent = "";
  }
  syncRecurrenceWithMultiMonth();
});

const voiceButton = document.getElementById("voiceButton");
if (voiceButton) {
  voiceButton.addEventListener("click", startVoiceEntry);
}

const voiceTypeButton = document.getElementById("voiceTypeButton");
if (voiceTypeButton) {
  voiceTypeButton.addEventListener("click", () => {
    const row = document.getElementById("voiceTypeRow");
    if (!row) return;
    row.classList.toggle("hidden");
    if (!row.classList.contains("hidden")) {
      const input = document.getElementById("voiceTextInput");
      if (input) input.focus();
    }
  });
}

const voiceTextSend = document.getElementById("voiceTextSend");
const voiceTextInput = document.getElementById("voiceTextInput");
if (voiceTextSend && voiceTextInput) {
  const sendTypedText = () => {
    const text = voiceTextInput.value.trim();
    if (!text) return;
    interpretExpenseText(text, "testo");
    voiceTextInput.value = "";
  };
  voiceTextSend.addEventListener("click", sendTypedText);
  voiceTextInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      // Dentro il form, Invio invierebbe la spesa: qui interpreta soltanto.
      event.preventDefault();
      sendTypedText();
    }
  });
}

const saveAiConfigButton = document.getElementById("saveAiConfigButton");
if (saveAiConfigButton) saveAiConfigButton.addEventListener("click", saveAiConfig);
const testAiConfigButton = document.getElementById("testAiConfigButton");
if (testAiConfigButton) testAiConfigButton.addEventListener("click", testAiConfig);
const clearAiConfigButton = document.getElementById("clearAiConfigButton");
if (clearAiConfigButton) clearAiConfigButton.addEventListener("click", clearAiConfig);

const reclassifyBody = document.getElementById("reclassifyBody");
if (reclassifyBody) {
  reclassifyBody.addEventListener("click", handleReclassifyClick);
}
const reclassifyCloseButton = document.getElementById("reclassifyClose");
if (reclassifyCloseButton) {
  reclassifyCloseButton.addEventListener("click", closeReclassifyModal);
}

const isGenericReimbursement = document.getElementById("isGenericReimbursement");
if (isGenericReimbursement) {
  isGenericReimbursement.addEventListener("change", event => {
    if (!event.target.checked) {
      resetReimbursementSourceMode();
    }
    updateGenericReimbursementMode();
  });
}

let multiReportResizeTimer = null;
window.addEventListener("resize", () => {
  if (getActiveViewId() !== "reportView") return;
  clearTimeout(multiReportResizeTimer);
  multiReportResizeTimer = setTimeout(() => {
    const data = getMultiReportData();
    drawMultiReportChart(data);
    renderCategoryTrendPanel(state.selectedReportMonth || getCurrentMonth());
  }, 200);
});


try {
  document.getElementById("appVersion").textContent = APP_VERSION;
  setupAutocomplete({ inputId: "description", getValues: getDescriptionSuggestionValues });
  setupAutocomplete({ inputId: "expenseTags", getValues: getTagSuggestionValues, tokenized: true });
  renderVoiceEntry();
  renderAiSettings();
  const ingestedSmsIds = ingestSmsFromUrl();
  syncTotalLimitWithCategories();
  state.selectedMonth = getCurrentMonth();
  setDefaultDate();
  renderAll();
  renderMultiReport();
  renderFamilyBudget();
  renderSmsBasket();
  if (ingestedSmsIds.length > 0) {
    // Un movimento è appena arrivato (MacroDroid/condivisione): si apre
    // la sezione Aggiungi e il form viene compilato subito con l'ultimo
    // messaggio, senza passare dal basket. Eventuali altri messaggi
    // restano nel basket; se il form fosse già occupato, la voce resta lì.
    showView("addView");
    autoApplySmsIfFormFree(ingestedSmsIds[ingestedSmsIds.length - 1]);
  } else {
    showDailyBackupReminderIfNeeded();
  }
  registerServiceWorker();
} catch (error) {
  console.error("Errore avvio app", error);
  alert("Errore di avvio app: " + error.message);
}
