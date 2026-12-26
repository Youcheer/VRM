/* -------------------------------------------------------------------------- */
/* Monthly Rental Calculator, Invoice Preview, History & PDF Generator        */
/* -------------------------------------------------------------------------- */

const DEFAULT_RENTAL_CONFIG = {
    monthlyRate: 0,
    monthlyKmLimit: 3000,
    extraKmRate: 50,
    billingMode: 'prorated', // 'prorated' or 'fixed'
    businessName: 'VRM Pro Vehicle Rentals',
    businessContact: '',
    renterName: '',
    renterContact: '',
    paymentNote: 'Please settle the balance within 5 days of invoice date.'
};

let _rentalConfig = { ...DEFAULT_RENTAL_CONFIG };
let _selectedInvoiceMonth = null; // 'YYYY-MM'
let _currentInvoiceCalc = null;

function getCurrentMonthKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthLabel(monthKey) {
    const [y, m] = monthKey.split('-').map(Number);
    const d = new Date(y, m - 1, 1);
    return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function shiftMonthKey(monthKey, delta) {
    const [y, m] = monthKey.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function parseLocalDate(str) {
    if (!str) return null;
    const parts = String(str).split('-').map(Number);
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
    }
    const d = new Date(str);
    if (isNaN(d.getTime())) return null;
    d.setHours(0, 0, 0, 0);
    return d;
}

async function loadRentalConfig() {
    try {
        const doc = await db.collection('settings').doc('rentalConfig').get();
        if (doc.exists) {
            _rentalConfig = { ...DEFAULT_RENTAL_CONFIG, ...doc.data() };
        }
    } catch (err) {
        console.warn('Could not load rentalConfig:', err);
    }
    return _rentalConfig;
}

let _isSavingRentalConfig = false;
async function saveRentalConfig(e) {
    e.preventDefault();
    if (_isSavingRentalConfig) return;
    if (currentUser.role !== 'admin') return alert('Admin permission required.');
    _isSavingRentalConfig = true;
    const btn = document.getElementById('rc-save-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Saving...'; }

    try {
        const cfg = {
            monthlyRate: Number(document.getElementById('rc-monthly-rate').value) || 0,
            monthlyKmLimit: Number(document.getElementById('rc-km-limit').value) || 0,
            extraKmRate: Number(document.getElementById('rc-extra-km-rate').value) || 0,
            billingMode: document.getElementById('rc-billing-mode').value || 'prorated',
            businessName: document.getElementById('rc-biz-name').value.trim(),
            businessContact: document.getElementById('rc-biz-contact').value.trim(),
            renterName: document.getElementById('rc-renter-name').value.trim(),
            renterContact: document.getElementById('rc-renter-contact').value.trim(),
            paymentNote: document.getElementById('rc-note').value.trim(),
            updatedAt: Date.now()
        };
        await db.collection('settings').doc('rentalConfig').set(cfg, { merge: true });
        _rentalConfig = { ...DEFAULT_RENTAL_CONFIG, ...cfg };
        showToast('Monthly rental settings saved!', 'success');
        await renderInvoicesTab(_selectedInvoiceMonth);
    } catch (err) {
        console.error(err);
        alert('Error saving rental settings: ' + err.message);
    } finally {
        _isSavingRentalConfig = false;
        if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerText = 'Save Rate Settings'; }
    }
}

async function calculateMonthlyRentalData(monthKey, extraCharge = 0, discount = 0, extraNote = '') {
    const [year, month] = monthKey.split('-').map(Number);
    const monthStart = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const monthEnd = new Date(year, month, 0, 0, 0, 0, 0);
    const daysInMonth = monthEnd.getDate();
    const nextMonthKey = shiftMonthKey(monthKey, 1);

    const [kmLogs, incomeLogs, vehicleSnap, savedSnap] = await Promise.all([
        fetchCollection('monthlyKm'),
        fetchCollection('rentIncome'),
        db.collection('vehicleInfo').limit(1).get(),
        db.collection('invoices').doc(`inv_${monthKey}`).get()
    ]);

    const vehicle = vehicleSnap.empty ? {} : vehicleSnap.docs[0].data();
    const savedInvoice = savedSnap.exists ? savedSnap.data() : null;

    // If caller didn't override adjustments, restore saved invoice's adjustments
    const finalExtraCharge = extraCharge !== null ? Number(extraCharge) : Number((savedInvoice && savedInvoice.extraCharge) || 0);
    const finalDiscount = discount !== null ? Number(discount) : Number((savedInvoice && savedInvoice.discount) || 0);
    const finalExtraNote = extraNote !== null ? extraNote : ((savedInvoice && savedInvoice.extraNote) || '');
    const linkedIds = (savedInvoice && Array.isArray(savedInvoice.linkedPaymentIds)) ? savedInvoice.linkedPaymentIds : null;

    const rentDaysSet = new Set();
    const personalDaysSet = new Set();
    let rentKm = 0;
    let personalKm = 0;
    const includedTrips = [];

    kmLogs.forEach(log => {
        const s = parseLocalDate(log.startDate || log.date);
        const e = parseLocalDate(log.endDate || log.startDate || log.date);
        if (!s || !e) return;

        // Check overlap with selected month
        if (e < monthStart || s > monthEnd) return;

        const effStart = s < monthStart ? monthStart : s;
        const effEnd = e > monthEnd ? monthEnd : e;

        const totalTripDays = Math.max(1, Math.floor((e - s) / 86400000) + 1);
        const overlapDays = Math.max(1, Math.floor((effEnd - effStart) / 86400000) + 1);
        const logKm = Number(log.drivenKm || log.monthlyKm || 0);
        const kmShare = Math.round((logKm * (overlapDays / totalTripDays)) * 10) / 10;

        const isRent = log.type === 'Rent';
        for (let d = new Date(effStart); d <= effEnd; d.setDate(d.getDate() + 1)) {
            if (isRent) rentDaysSet.add(d.getDate());
            else personalDaysSet.add(d.getDate());
        }

        if (isRent) {
            rentKm += kmShare;
            includedTrips.push({
                startDate: `${effStart.getFullYear()}-${String(effStart.getMonth() + 1).padStart(2, '0')}-${String(effStart.getDate()).padStart(2, '0')}`,
                endDate: `${effEnd.getFullYear()}-${String(effEnd.getMonth() + 1).padStart(2, '0')}-${String(effEnd.getDate()).padStart(2, '0')}`,
                days: overlapDays,
                km: kmShare,
                startKm: Number(log.startKm || 0),
                endKm: Number(log.endKm || 0),
                isPartial: effStart.getTime() !== s.getTime() || effEnd.getTime() !== e.getTime()
            });
        } else {
            personalKm += kmShare;
        }
    });

    includedTrips.sort((a, b) => a.startDate.localeCompare(b.startDate));

    const rentDays = rentDaysSet.size;
    const personalDays = personalDaysSet.size;
    rentKm = Math.round(rentKm);
    personalKm = Math.round(personalKm);

    // Match payments for this billing month:
    // 1. If user manually linked specific payments to this invoice, use those exact payments!
    // 2. Otherwise default to "Arrears" matching: payments whose due date is in the NEXT month
    //    (e.g., November rent due on 01 Dec 2026 & paid in Dec 2026).
    const monthPayments = linkedIds !== null
        ? incomeLogs.filter(p => linkedIds.includes(p.id))
        : incomeLogs.filter(p => {
            const dueDate = p.paymentDueDate || '';
            if (dueDate && String(dueDate).startsWith(nextMonthKey)) return true;
            return false;
        });
    const paymentsReceived = monthPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    // Calculate charges based on rentalConfig
    const monthlyRate = Number(_rentalConfig.monthlyRate) || 0;
    const monthlyKmLimit = Number(_rentalConfig.monthlyKmLimit) || 0;
    const extraKmRate = Number(_rentalConfig.extraKmRate) || 0;
    const billingMode = _rentalConfig.billingMode || 'prorated';

    const dailyRate = daysInMonth > 0 ? (monthlyRate / daysInMonth) : 0;
    const baseRent = billingMode === 'fixed'
        ? monthlyRate
        : Math.round(dailyRate * rentDays);

    const allowedKm = billingMode === 'fixed'
        ? monthlyKmLimit
        : Math.round((monthlyKmLimit / daysInMonth) * rentDays);

    const extraKm = Math.max(0, rentKm - allowedKm);
    const extraKmCharge = Math.round(extraKm * extraKmRate);

    const totalPayable = Math.max(0, Math.round(baseRent + extraKmCharge + finalExtraCharge - finalDiscount));
    const balanceDue = Math.round(totalPayable - paymentsReceived);

    let status = 'No Rent';
    if (totalPayable > 0) {
        if (balanceDue <= 0) status = 'Paid';
        else if (paymentsReceived > 0) status = 'Partial';
        else status = 'Unpaid';
    } else if (paymentsReceived > 0) {
        status = 'Paid';
    }

    return {
        invoiceNumber: `INV-${monthKey.replace('-', '')}-001`,
        monthKey,
        monthLabel: getMonthLabel(monthKey),
        daysInMonth,
        rentDays,
        personalDays,
        rentKm,
        personalKm,
        monthlyRate,
        dailyRate: Math.round(dailyRate),
        monthlyKmLimit,
        allowedKm,
        extraKm,
        extraKmRate,
        extraKmCharge,
        billingMode,
        baseRent,
        extraCharge: finalExtraCharge,
        extraNote: finalExtraNote,
        discount: finalDiscount,
        totalPayable,
        paymentsReceived,
        balanceDue,
        status,
        includedTrips,
        monthPayments,
        allIncomeLogs: incomeLogs,
        linkedPaymentIds: monthPayments.map(p => p.id),
        isManualPaymentLink: linkedIds !== null,
        nextMonthKey,
        vehicle,
        config: { ..._rentalConfig },
        savedAt: savedInvoice ? savedInvoice.savedAt : null
    };
}

function getStatusBadgeClasses(status) {
    if (status === 'Paid') return 'bg-emerald-100 text-emerald-700 border-emerald-200';
    if (status === 'Partial') return 'bg-amber-100 text-amber-700 border-amber-200';
    if (status === 'Unpaid') return 'bg-red-100 text-red-700 border-red-200';
    return 'bg-slate-100 text-slate-600 border-slate-200';
}

async function changeInvoiceMonth(newMonthKey, scrollToPreview = false) {
    if (!newMonthKey) return;
    _selectedInvoiceMonth = newMonthKey;
    await renderInvoicesTab(newMonthKey);
    if (scrollToPreview) {
        const el = document.getElementById('invoice-preview-container');
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            el.classList.add('ring-2', 'ring-indigo-400', 'rounded-2xl');
            setTimeout(() => el.classList.remove('ring-2', 'ring-indigo-400', 'rounded-2xl'), 1500);
        }
    }
}

async function openSavedInvoicePDF(monthKey) {
    await changeInvoiceMonth(monthKey, false);
    await generateInvoicePDF();
}

function openLinkPaymentsModal() {
    if (!_currentInvoiceCalc) return;
    const calc = _currentInvoiceCalc;
    const selectedSet = new Set(calc.linkedPaymentIds || []);
    const allLogs = (calc.allIncomeLogs || []).slice().sort((a, b) => {
        const da = a.paymentReceivedDate || a.date || '';
        const db2 = b.paymentReceivedDate || b.date || '';
        return db2.localeCompare(da);
    });

    const rows = allLogs.length === 0
        ? `<p class="text-sm text-slate-400 text-center py-6">No income records found.</p>`
        : allLogs.map(p => {
            const checked = selectedSet.has(p.id) ? 'checked' : '';
            const recDate = formatDate(p.paymentReceivedDate || p.date);
            const dueDate = p.paymentDueDate ? formatDate(p.paymentDueDate) : '-';
            return `<label class="flex items-start gap-3 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                <input type="checkbox" class="inv-pay-checkbox mt-1 w-4 h-4 accent-indigo-600" value="${escapeHtml(p.id)}" ${checked}>
                <div class="flex-1 min-w-0 text-xs">
                    <div class="flex justify-between gap-2">
                        <span class="font-bold text-slate-800">${formatCurrency(p.amount)}</span>
                        <span class="text-slate-500">Received: ${escapeHtml(recDate)}</span>
                    </div>
                    <p class="text-slate-600 mt-0.5 truncate">${escapeHtml(p.remark || 'Rent Payment')}</p>
                    <p class="text-[10px] text-slate-400">Due: ${escapeHtml(dueDate)}</p>
                </div>
            </label>`;
        }).join('');

    document.getElementById('modal-title').innerText = `Select Payments for ${calc.monthLabel}`;
    document.getElementById('modal-body').innerHTML = `
        <p class="text-xs text-slate-500 mb-3">Tick all payment(s) that belong to <b>${escapeHtml(calc.monthLabel)}</b> (even if received in the next month).</p>
        <div class="space-y-2 max-h-80 overflow-y-auto pr-1">${rows}</div>
        <div class="mt-4 pt-3 border-t border-slate-100 flex justify-end gap-2">
            <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-lg text-sm bg-slate-100 text-slate-600">Cancel</button>
            <button type="button" onclick="saveLinkedPayments()" class="px-4 py-2 rounded-lg text-sm bg-primary text-white font-medium">Apply Payments</button>
        </div>`;
    document.getElementById('app-modal').classList.remove('hidden');
}

async function saveLinkedPayments() {
    if (!_currentInvoiceCalc) return;
    const ids = Array.from(document.querySelectorAll('.inv-pay-checkbox:checked')).map(el => el.value);
    const monthKey = _currentInvoiceCalc.monthKey;
    try {
        await db.collection('invoices').doc(`inv_${monthKey}`).set({
            invoiceNumber: _currentInvoiceCalc.invoiceNumber,
            monthKey,
            monthLabel: _currentInvoiceCalc.monthLabel,
            linkedPaymentIds: ids,
            updatedAt: Date.now()
        }, { merge: true });
        closeModal();
        showToast(`Linked ${ids.length} payment(s) to ${getMonthLabel(monthKey)}!`, 'success');
        await renderInvoicesTab(monthKey);
    } catch (err) {
        console.error(err);
        alert('Error linking payments: ' + err.message);
    }
}

async function recalculateInvoiceAdjustments() {
    const extraVal = Number(document.getElementById('inv-extra-charge')?.value || 0);
    const discVal = Number(document.getElementById('inv-discount')?.value || 0);
    const noteVal = (document.getElementById('inv-extra-note')?.value || '').trim();
    _currentInvoiceCalc = await calculateMonthlyRentalData(_selectedInvoiceMonth, extraVal, discVal, noteVal);
    renderInvoicePreviewBody(_currentInvoiceCalc);
}

function renderInvoicePreviewBody(calc) {
    const el = document.getElementById('invoice-preview-container');
    if (!el || !calc) return;

    const v = calc.vehicle || {};
    const cfg = calc.config || {};
    const vTitle = [v.make, v.model, v.year].filter(Boolean).join(' ') || 'Vehicle';

    const tripsHtml = calc.includedTrips.length === 0
        ? `<tr><td colspan="4" class="px-4 py-3 text-center text-xs text-slate-400">No Rent trips recorded in ${escapeHtml(calc.monthLabel)}.</td></tr>`
        : calc.includedTrips.map(t => `
            <tr class="border-t border-slate-100">
                <td class="px-4 py-2 text-xs text-slate-700">${escapeHtml(formatDate(t.startDate))} — ${escapeHtml(formatDate(t.endDate))}${t.isPartial ? ' <span class="text-[10px] text-indigo-500">(prorated)</span>' : ''}</td>
                <td class="px-4 py-2 text-xs text-center text-slate-600">${t.days}</td>
                <td class="px-4 py-2 text-xs text-right text-slate-600">${formatKm(t.startKm)} → ${formatKm(t.endKm)}</td>
                <td class="px-4 py-2 text-xs text-right font-semibold text-slate-800">${formatKm(t.km)} km</td>
            </tr>`).join('');

    const paymentsHtml = calc.monthPayments.length === 0
        ? `<tr><td colspan="3" class="px-4 py-3 text-center text-xs text-slate-400">No payments recorded for ${escapeHtml(calc.monthLabel)}.</td></tr>`
        : calc.monthPayments.map(p => `
            <tr class="border-t border-slate-100">
                <td class="px-4 py-2 text-xs text-slate-700">${escapeHtml(formatDate(p.paymentReceivedDate || p.date))}</td>
                <td class="px-4 py-2 text-xs text-slate-500">${escapeHtml(p.remark || 'Monthly Rent Payment')}</td>
                <td class="px-4 py-2 text-xs text-right font-semibold text-emerald-600">${formatCurrency(p.amount)}</td>
            </tr>`).join('');

    el.innerHTML = `
        <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <!-- Invoice Header -->
            <div class="bg-gradient-to-r from-indigo-600 to-indigo-800 text-white p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <p class="text-xs uppercase tracking-widest text-indigo-200 font-semibold">Monthly Rental Invoice</p>
                    <h3 class="text-2xl font-bold mt-0.5">${escapeHtml(cfg.businessName || 'VRM Pro Vehicle Rentals')}</h3>
                    ${cfg.businessContact ? `<p class="text-xs text-indigo-100 mt-1">${escapeHtml(cfg.businessContact)}</p>` : ''}
                </div>
                <div class="sm:text-right">
                    <p class="font-mono text-sm font-bold">${escapeHtml(calc.invoiceNumber)}</p>
                    <p class="text-xs text-indigo-100 mt-0.5">Billing Period: ${escapeHtml(calc.monthLabel)}</p>
                    <span class="inline-block mt-2 px-3 py-1 rounded-full text-xs font-bold border ${getStatusBadgeClasses(calc.status)}">${escapeHtml(calc.status)}</span>
                </div>
            </div>

            <!-- Renter & Vehicle Info -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 p-6 bg-slate-50 border-b border-slate-200 text-sm">
                <div>
                    <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Bill To (Renter)</p>
                    <p class="font-semibold text-slate-800">${escapeHtml(cfg.renterName || 'Not set (update in Rate Settings)')}</p>
                    ${cfg.renterContact ? `<p class="text-xs text-slate-500 mt-0.5">${escapeHtml(cfg.renterContact)}</p>` : ''}
                </div>
                <div class="sm:text-right">
                    <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Vehicle Details</p>
                    <p class="font-semibold text-slate-800">${escapeHtml(v.vehicleNumber || '-')} — ${escapeHtml(vTitle)}</p>
                    <p class="text-xs text-slate-500 mt-0.5">Billing Mode: ${calc.billingMode === 'fixed' ? 'Fixed Monthly Rate' : `Prorated (${formatCurrency(calc.dailyRate)}/day × ${calc.rentDays} days)`}</p>
                </div>
            </div>

            <!-- Itemized Calculation Table -->
            <div class="p-6">
                <table class="w-full text-sm border border-slate-200 rounded-xl overflow-hidden">
                    <thead class="bg-slate-50 text-xs uppercase text-slate-500">
                        <tr>
                            <th class="px-4 py-3 text-left font-semibold">Description</th>
                            <th class="px-4 py-3 text-right font-semibold">Amount (LKR)</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        <tr>
                            <td class="px-4 py-3">
                                <p class="font-medium text-slate-800">Base Vehicle Rental (${escapeHtml(calc.monthLabel)})</p>
                                <p class="text-xs text-slate-500">${calc.billingMode === 'fixed' ? `Fixed Monthly Rate (${formatCurrency(calc.monthlyRate)})` : `${calc.rentDays} Rent day(s) out of ${calc.daysInMonth} days @ ${formatCurrency(calc.dailyRate)}/day`}</p>
                            </td>
                            <td class="px-4 py-3 text-right font-semibold text-slate-800">${formatCurrency(calc.baseRent)}</td>
                        </tr>
                        <tr>
                            <td class="px-4 py-3">
                                <p class="font-medium text-slate-800">Extra KM Charge</p>
                                <p class="text-xs text-slate-500">Driven: ${formatKm(calc.rentKm)} km | Allowed: ${formatKm(calc.allowedKm)} km | Extra: ${formatKm(calc.extraKm)} km × ${formatCurrency(calc.extraKmRate)}/km</p>
                            </td>
                            <td class="px-4 py-3 text-right font-semibold ${calc.extraKmCharge > 0 ? 'text-amber-600' : 'text-slate-600'}">${formatCurrency(calc.extraKmCharge)}</td>
                        </tr>
                        ${calc.extraCharge > 0 ? `
                        <tr>
                            <td class="px-4 py-3">
                                <p class="font-medium text-slate-800">Additional Charges</p>
                                <p class="text-xs text-slate-500">${escapeHtml(calc.extraNote || 'Extra fee / adjustment')}</p>
                            </td>
                            <td class="px-4 py-3 text-right font-semibold text-slate-800">${formatCurrency(calc.extraCharge)}</td>
                        </tr>` : ''}
                        ${calc.discount > 0 ? `
                        <tr>
                            <td class="px-4 py-3">
                                <p class="font-medium text-emerald-700">Discount / Deduction</p>
                            </td>
                            <td class="px-4 py-3 text-right font-semibold text-emerald-600">- ${formatCurrency(calc.discount)}</td>
                        </tr>` : ''}
                        <tr class="bg-slate-50">
                            <td class="px-4 py-3 font-bold text-slate-800">Total Payable</td>
                            <td class="px-4 py-3 text-right font-bold text-slate-800">${formatCurrency(calc.totalPayable)}</td>
                        </tr>
                        <tr>
                            <td class="px-4 py-3 font-medium text-emerald-500">Payments Received (${calc.monthPayments.length}) ${calc.isManualPaymentLink ? '<span class="text-[10px] text-indigo-400 ml-1">(linked)</span>' : '<span class="text-[10px] text-slate-400 ml-1">(due next month)</span>'}</td>
                            <td class="px-4 py-3 text-right font-semibold text-emerald-500">- ${formatCurrency(calc.paymentsReceived)}</td>
                        </tr>
                        <tr class="bg-indigo-500/15">
                            <td class="px-4 py-3.5 text-base font-bold text-primary">Balance Due</td>
                            <td class="px-4 py-3.5 text-right text-lg font-extrabold ${calc.balanceDue > 0 ? 'text-red-500' : 'text-emerald-500'}">${formatCurrency(calc.balanceDue)}</td>
                        </tr>
                    </tbody>
                </table>

                <!-- Trip Logs & Payment Breakdown -->
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
                    <div>
                        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2"><i class="fa-solid fa-road mr-1"></i> Included Rent Trips (${calc.rentDays} days | ${formatKm(calc.rentKm)} km)</h4>
                        <div class="border border-slate-200 rounded-xl overflow-hidden">
                            <table class="w-full text-left">
                                <thead class="bg-slate-50 text-[10px] uppercase text-slate-500">
                                    <tr>
                                        <th class="px-4 py-2">Dates</th>
                                        <th class="px-4 py-2 text-center">Days</th>
                                        <th class="px-4 py-2 text-right">Odometer</th>
                                        <th class="px-4 py-2 text-right">KM</th>
                                    </tr>
                                </thead>
                                <tbody>${tripsHtml}</tbody>
                            </table>
                        </div>
                    </div>
                    <div>
                        <div class="flex items-center justify-between mb-2">
                            <h4 class="text-xs font-bold uppercase tracking-wider text-slate-500"><i class="fa-solid fa-wallet mr-1"></i> Payments for ${escapeHtml(calc.monthLabel)}</h4>
                            ${currentUser.role === 'admin' ? `<button onclick="openLinkPaymentsModal()" class="text-[11px] font-semibold text-primary hover:underline"><i class="fa-solid fa-link mr-1"></i>Select / Link Payments</button>` : ''}
                        </div>
                        <div class="border border-slate-200 rounded-xl overflow-hidden">
                            <table class="w-full text-left">
                                <thead class="bg-slate-50 text-[10px] uppercase text-slate-500">
                                    <tr>
                                        <th class="px-4 py-2">Date</th>
                                        <th class="px-4 py-2">Remark</th>
                                        <th class="px-4 py-2 text-right">Amount</th>
                                    </tr>
                                </thead>
                                <tbody>${paymentsHtml}</tbody>
                            </table>
                        </div>
                    </div>
                </div>

                ${calc.savedAt ? `<p class="text-[11px] text-slate-400 mt-5 text-right"><i class="fa-solid fa-cloud-check mr-1"></i>Snapshot saved on ${new Date(calc.savedAt).toLocaleString()}</p>` : ''}
            </div>
        </div>
    `;
}

async function saveCurrentInvoice() {
    if (!_currentInvoiceCalc) return;
    if (currentUser.role !== 'admin') return alert('Admin permission required.');
    const btn = document.getElementById('btn-save-invoice');
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i>Saving...'; }

    try {
        const c = _currentInvoiceCalc;
        const docId = `inv_${c.monthKey}`;
        const payload = {
            invoiceNumber: c.invoiceNumber,
            monthKey: c.monthKey,
            monthLabel: c.monthLabel,
            daysInMonth: c.daysInMonth,
            rentDays: c.rentDays,
            rentKm: c.rentKm,
            allowedKm: c.allowedKm,
            extraKm: c.extraKm,
            monthlyRate: c.monthlyRate,
            billingMode: c.billingMode,
            baseRent: c.baseRent,
            extraKmCharge: c.extraKmCharge,
            extraCharge: c.extraCharge,
            extraNote: c.extraNote,
            discount: c.discount,
            totalPayable: c.totalPayable,
            paymentsReceived: c.paymentsReceived,
            linkedPaymentIds: c.linkedPaymentIds || [],
            balanceDue: c.balanceDue,
            status: c.status,
            renterName: c.config.renterName || '',
            savedAt: Date.now(),
            createdAt: Date.now(),
            savedBy: currentUser.username
        };
        await db.collection('invoices').doc(docId).set(payload, { merge: true });
        showToast(`Invoice ${c.invoiceNumber} saved!`, 'success');
        await renderInvoicesTab(c.monthKey);
    } catch (err) {
        console.error(err);
        alert('Error saving invoice: ' + err.message);
    } finally {
        if (btn && document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-floppy-disk mr-2"></i>Save Invoice'; }
    }
}

async function generateInvoicePDF() {
    if (!_currentInvoiceCalc) return;
    const calc = _currentInvoiceCalc;
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pw = doc.internal.pageSize.getWidth();
    const m = 15;
    const v = calc.vehicle || {};
    const cfg = calc.config || {};
    const vTitle = [v.make, v.model, v.year].filter(Boolean).join(' ') || 'Vehicle';

    // Top Header Banner
    doc.setFillColor(79, 70, 229);
    doc.rect(0, 0, pw, 36, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.text(cfg.businessName || 'VRM Pro Vehicle Rentals', m, 15);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    if (cfg.businessContact) doc.text(cfg.businessContact, m, 22);
    doc.text('Monthly Vehicle Rental Invoice', m, 29);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(calc.invoiceNumber, pw - m, 15, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Period: ${calc.monthLabel}`, pw - m, 22, { align: 'right' });
    doc.text(`Issued: ${formatDate(new Date().toISOString().split('T')[0])}`, pw - m, 29, { align: 'right' });

    // Renter & Vehicle Box
    let y = 46;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(m, y, pw - m * 2, 26, 3, 3, 'FD');

    doc.setTextColor(100, 116, 139);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('BILL TO (RENTER)', m + 5, y + 7);
    doc.text('VEHICLE DETAILS', pw / 2 + 5, y + 7);

    doc.setTextColor(15, 23, 42);
    doc.setFontSize(10);
    doc.text(cfg.renterName || 'N/A', m + 5, y + 14);
    doc.text(`${v.vehicleNumber || '-'} (${vTitle})`, pw / 2 + 5, y + 14);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    if (cfg.renterContact) doc.text(cfg.renterContact, m + 5, y + 20);
    doc.text(`Status: ${calc.status} | Mode: ${calc.billingMode === 'fixed' ? 'Fixed Monthly' : 'Prorated by Days'}`, pw / 2 + 5, y + 20);

    // Quick KPI Strip
    y += 33;
    const boxW = (pw - m * 2 - 9) / 4;
    const kpis = [
        ['RENT DAYS', `${calc.rentDays} / ${calc.daysInMonth}`],
        ['RENT KM', `${formatKm(calc.rentKm)} km`],
        ['ALLOWED KM', `${formatKm(calc.allowedKm)} km`],
        ['EXTRA KM', `${formatKm(calc.extraKm)} km`]
    ];
    kpis.forEach((k, idx) => {
        const bx = m + idx * (boxW + 3);
        doc.setFillColor(241, 245, 249);
        doc.roundedRect(bx, y, boxW, 15, 2, 2, 'F');
        doc.setTextColor(100, 116, 139);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.text(k[0], bx + boxW / 2, y + 5.5, { align: 'center' });
        doc.setTextColor(30, 41, 59);
        doc.setFontSize(10);
        doc.text(k[1], bx + boxW / 2, y + 12, { align: 'center' });
    });

    // Itemized Invoice Table
    y += 22;
    const rows = [
        [
            `Base Vehicle Rental (${calc.monthLabel})\n${calc.billingMode === 'fixed' ? `Fixed monthly rate` : `${calc.rentDays} day(s) x ${formatCurrency(calc.dailyRate)}/day`}`,
            formatCurrency(calc.baseRent)
        ],
        [
            `Extra KM Charge\nDriven ${formatKm(calc.rentKm)} km | Allowed ${formatKm(calc.allowedKm)} km | Extra ${formatKm(calc.extraKm)} km x ${formatCurrency(calc.extraKmRate)}/km`,
            formatCurrency(calc.extraKmCharge)
        ]
    ];
    if (calc.extraCharge > 0) {
        rows.push([`Additional Charges\n${calc.extraNote || 'Adjustment'}`, formatCurrency(calc.extraCharge)]);
    }
    if (calc.discount > 0) {
        rows.push(['Discount / Deduction', `- ${formatCurrency(calc.discount)}`]);
    }
    rows.push([{ content: 'TOTAL PAYABLE', styles: { fontStyle: 'bold', fillColor: [248, 250, 252] } }, { content: formatCurrency(calc.totalPayable), styles: { fontStyle: 'bold', fillColor: [248, 250, 252] } }]);
    rows.push(['Payments Received', `- ${formatCurrency(calc.paymentsReceived)}`]);
    rows.push([
        { content: 'BALANCE DUE', styles: { fontStyle: 'bold', fillColor: [238, 242, 255], textColor: [67, 56, 202] } },
        { content: formatCurrency(calc.balanceDue), styles: { fontStyle: 'bold', fillColor: [238, 242, 255], textColor: calc.balanceDue > 0 ? [220, 38, 38] : [5, 150, 105] } }
    ]);

    doc.autoTable({
        startY: y,
        head: [['Description', 'Amount (LKR)']],
        body: rows,
        margin: { left: m, right: m },
        headStyles: { fillColor: [51, 65, 85], textColor: 255, fontSize: 9 },
        bodyStyles: { fontSize: 9, textColor: [30, 41, 59] },
        columnStyles: { 1: { halign: 'right', cellWidth: 45 } }
    });

    y = doc.lastAutoTable.finalY + 8;

    // Included Trips Table
    if (calc.includedTrips.length > 0) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.setTextColor(30, 41, 59);
        doc.text('Included Rental Trips', m, y);
        doc.autoTable({
            startY: y + 3,
            head: [['Date Range', 'Days', 'Odometer', 'KM']],
            body: calc.includedTrips.map(t => [
                `${formatDate(t.startDate)} - ${formatDate(t.endDate)}${t.isPartial ? ' (prorated)' : ''}`,
                String(t.days),
                `${formatKm(t.startKm)} -> ${formatKm(t.endKm)}`,
                `${formatKm(t.km)} km`
            ]),
            margin: { left: m, right: m },
            headStyles: { fillColor: [71, 85, 105], fontSize: 8 },
            bodyStyles: { fontSize: 8 },
            columnStyles: { 1: { halign: 'center' }, 2: { halign: 'right' }, 3: { halign: 'right' } }
        });
        y = doc.lastAutoTable.finalY + 8;
    }

    // Payments Received Table
    if (calc.monthPayments.length > 0) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.setTextColor(30, 41, 59);
        doc.text('Payments Received', m, y);
        doc.autoTable({
            startY: y + 3,
            head: [['Date', 'Remark', 'Amount']],
            body: calc.monthPayments.map(p => [
                formatDate(p.paymentReceivedDate || p.date),
                p.remark || 'Monthly Rent Payment',
                formatCurrency(p.amount)
            ]),
            margin: { left: m, right: m },
            headStyles: { fillColor: [16, 185, 129], fontSize: 8 },
            bodyStyles: { fontSize: 8 },
            columnStyles: { 2: { halign: 'right' } }
        });
        y = doc.lastAutoTable.finalY + 10;
    }

    // Footer Note & Signatures
    if (y > 245) { doc.addPage(); y = 20; }
    if (cfg.paymentNote) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(8.5);
        doc.setTextColor(100, 116, 139);
        doc.text(`Note: ${cfg.paymentNote}`, m, y);
        y += 14;
    } else {
        y += 8;
    }

    doc.setDrawColor(148, 163, 184);
    doc.line(m, y + 10, m + 55, y + 10);
    doc.line(pw - m - 55, y + 10, pw - m, y + 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text('Authorized Signature (Owner)', m, y + 15);
    doc.text('Renter Signature', pw - m - 55, y + 15);

    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text('Generated by VRM Pro Cloud System', pw / 2, 287, { align: 'center' });

    doc.save(`${calc.invoiceNumber}_${v.vehicleNumber || 'Vehicle'}.pdf`);
    showToast('Invoice PDF downloaded!', 'success');
}

async function renderInvoicesTab(monthKey = null) {
    if (!_selectedInvoiceMonth) _selectedInvoiceMonth = monthKey || getCurrentMonthKey();
    else if (monthKey) _selectedInvoiceMonth = monthKey;

    await loadRentalConfig();
    const calc = await calculateMonthlyRentalData(_selectedInvoiceMonth, null, null, null);
    _currentInvoiceCalc = calc;

    const savedInvoices = await fetchCollection('invoices');
    const isAdmin = currentUser.role === 'admin';
    const disabled = isAdmin ? '' : 'disabled';

    const historyRows = savedInvoices.length === 0
        ? `<tr><td colspan="6" class="px-4 py-6 text-center text-xs text-slate-400">No saved invoices yet. Click "Save Invoice" to archive a month's report.</td></tr>`
        : savedInvoices.map(inv => `
            <tr class="hover:bg-slate-50 border-t border-slate-100 text-sm">
                <td data-label="Invoice" class="px-4 py-3 font-mono font-semibold text-indigo-600">${escapeHtml(inv.invoiceNumber || inv.id)}</td>
                <td data-label="Month" class="px-4 py-3 text-slate-700">${escapeHtml(inv.monthLabel || inv.monthKey)}</td>
                <td data-label="Days / KM" class="px-4 py-3 text-slate-600">${inv.rentDays || 0} days / ${formatKm(inv.rentKm || 0)} km</td>
                <td data-label="Total" class="px-4 py-3 font-semibold text-slate-800">${formatCurrency(inv.totalPayable || 0)}</td>
                <td data-label="Status" class="px-4 py-3"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold border ${getStatusBadgeClasses(inv.status)}">${escapeHtml(inv.status || '-')}</span></td>
                <td data-label="Action" class="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    <button onclick="changeInvoiceMonth('${escapeHtml(inv.monthKey)}', true)" class="px-2.5 py-1 rounded-md bg-indigo-500/15 text-primary hover:bg-indigo-500/25 text-xs font-semibold">Open</button>
                    <button onclick="openSavedInvoicePDF('${escapeHtml(inv.monthKey)}')" class="px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25 text-xs font-semibold"><i class="fa-solid fa-file-pdf"></i> PDF</button>
                </td>
            </tr>`).join('');

    const html = `
        <div class="space-y-6 fade-in max-w-6xl mx-auto">
            <!-- Top Controls Bar -->
            <div class="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-sm">
                <div class="flex items-center gap-2 flex-wrap">
                    <button onclick="changeInvoiceMonth('${shiftMonthKey(_selectedInvoiceMonth, -1)}')" class="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-sm"><i class="fa-solid fa-chevron-left"></i></button>
                    <input type="month" value="${_selectedInvoiceMonth}" onchange="changeInvoiceMonth(this.value)" class="border border-slate-200 rounded-lg px-3 py-2 text-sm font-semibold text-slate-800">
                    <button onclick="changeInvoiceMonth('${shiftMonthKey(_selectedInvoiceMonth, 1)}')" class="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-sm"><i class="fa-solid fa-chevron-right"></i></button>
                </div>
                <div class="flex items-center gap-2 flex-wrap">
                    <button onclick="document.getElementById('rental-settings-panel').classList.toggle('hidden')" class="px-4 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-medium">
                        <i class="fa-solid fa-sliders mr-1.5"></i> Rate Settings
                    </button>
                    ${isAdmin ? `<button id="btn-save-invoice" onclick="saveCurrentInvoice()" class="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium shadow-sm">
                        <i class="fa-solid fa-floppy-disk mr-1.5"></i> Save Invoice
                    </button>` : ''}
                    <button onclick="generateInvoicePDF()" class="px-4 py-2 rounded-lg bg-primary hover:bg-primaryHover text-white text-sm font-medium shadow-sm">
                        <i class="fa-solid fa-file-pdf mr-1.5"></i> Download PDF
                    </button>
                </div>
            </div>

            <!-- Collapsible Rental Rate Settings -->
            <div id="rental-settings-panel" class="${_rentalConfig.monthlyRate > 0 ? 'hidden' : ''} bg-white rounded-2xl border border-indigo-200 p-5 shadow-sm">
                <h3 class="text-sm font-bold text-indigo-700 uppercase tracking-wider mb-4"><i class="fa-solid fa-file-signature mr-2"></i>Monthly Rental Rate Settings</h3>
                <form onsubmit="saveRentalConfig(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Monthly Rate (Rs.)</label>
                        <input type="number" id="rc-monthly-rate" required min="0" value="${_rentalConfig.monthlyRate || ''}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" placeholder="e.g. 150000">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Monthly KM Limit</label>
                        <input type="number" id="rc-km-limit" required min="0" value="${_rentalConfig.monthlyKmLimit}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" placeholder="e.g. 3000">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Extra KM Rate (Rs./km)</label>
                        <input type="number" id="rc-extra-km-rate" required min="0" value="${_rentalConfig.extraKmRate}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm" placeholder="e.g. 50">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Billing Mode</label>
                        <select id="rc-billing-mode" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                            <option value="prorated" ${_rentalConfig.billingMode === 'prorated' ? 'selected' : ''}>Prorated by Rent Days</option>
                            <option value="fixed" ${_rentalConfig.billingMode === 'fixed' ? 'selected' : ''}>Fixed Full Monthly Rate</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Owner / Business Name</label>
                        <input type="text" id="rc-biz-name" value="${escapeHtml(_rentalConfig.businessName)}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Owner Phone / Address</label>
                        <input type="text" id="rc-biz-contact" value="${escapeHtml(_rentalConfig.businessContact)}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Renter / Company Name</label>
                        <input type="text" id="rc-renter-name" value="${escapeHtml(_rentalConfig.renterName)}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Renter Contact No.</label>
                        <input type="text" id="rc-renter-contact" value="${escapeHtml(_rentalConfig.renterContact)}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                    </div>
                    <div class="sm:col-span-2 lg:col-span-3">
                        <label class="block text-xs font-semibold text-slate-500 mb-1">Invoice Footer Note</label>
                        <input type="text" id="rc-note" value="${escapeHtml(_rentalConfig.paymentNote)}" ${disabled} class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                    </div>
                    ${isAdmin ? `<div class="flex items-end"><button type="submit" id="rc-save-btn" class="w-full bg-primary hover:bg-primaryHover text-white px-4 py-2 rounded-lg text-sm font-medium shadow-sm">Save Rate Settings</button></div>` : ''}
                </form>
            </div>

            <!-- 4 KPI Summary Cards -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
                    <p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Rent Days</p>
                    <p class="text-2xl font-bold text-slate-800 mt-1">${calc.rentDays} <span class="text-xs font-normal text-slate-400">/ ${calc.daysInMonth}</span></p>
                    <p class="text-[11px] text-slate-500 mt-1">Personal: ${calc.personalDays} days (excluded)</p>
                </div>
                <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
                    <p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Rent KM</p>
                    <p class="text-2xl font-bold text-slate-800 mt-1">${formatKm(calc.rentKm)} <span class="text-xs font-normal text-slate-400">km</span></p>
                    <p class="text-[11px] ${calc.extraKm > 0 ? 'text-amber-600 font-semibold' : 'text-slate-500'} mt-1">${calc.extraKm > 0 ? `+${formatKm(calc.extraKm)} extra km` : `Limit: ${formatKm(calc.allowedKm)} km`}</p>
                </div>
                <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
                    <p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Payable</p>
                    <p class="text-2xl font-bold text-indigo-600 mt-1">${formatCurrency(calc.totalPayable)}</p>
                    <p class="text-[11px] text-slate-500 mt-1">Received: ${formatCurrency(calc.paymentsReceived)}</p>
                </div>
                <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
                    <p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">Balance Due</p>
                    <p class="text-2xl font-bold ${calc.balanceDue > 0 ? 'text-red-600' : 'text-emerald-600'} mt-1">${formatCurrency(calc.balanceDue)}</p>
                    <span class="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${getStatusBadgeClasses(calc.status)}">${escapeHtml(calc.status)}</span>
                </div>
            </div>

            <!-- Optional Adjustments Bar -->
            <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Additional Charge (Rs.)</label>
                    <input type="number" id="inv-extra-charge" min="0" value="${calc.extraCharge || 0}" class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Charge Note</label>
                    <input type="text" id="inv-extra-note" value="${escapeHtml(calc.extraNote || '')}" placeholder="e.g. Cleaning / Highway" class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-slate-500 mb-1">Discount (Rs.)</label>
                    <input type="number" id="inv-discount" min="0" value="${calc.discount || 0}" class="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm">
                </div>
                <button onclick="recalculateInvoiceAdjustments()" class="bg-slate-800 hover:bg-slate-900 text-white px-4 py-2 rounded-lg text-sm font-medium">
                    <i class="fa-solid fa-calculator mr-1.5"></i> Update Preview
                </button>
            </div>

            <!-- Live Invoice Preview -->
            <div id="invoice-preview-container"></div>

            <!-- Saved Invoice History -->
            <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div class="px-5 py-4 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
                    <h3 class="font-semibold text-sm text-slate-700"><i class="fa-solid fa-clock-rotate-left mr-2"></i>Saved Invoice History</h3>
                    <span class="text-xs text-slate-400">${savedInvoices.length} invoice(s)</span>
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-left border-collapse">
                        <thead class="bg-slate-50/60 text-xs uppercase text-slate-500 border-b border-slate-200">
                            <tr>
                                <th class="px-4 py-3 font-medium">Invoice #</th>
                                <th class="px-4 py-3 font-medium">Month</th>
                                <th class="px-4 py-3 font-medium">Days / KM</th>
                                <th class="px-4 py-3 font-medium">Total</th>
                                <th class="px-4 py-3 font-medium">Status</th>
                                <th class="px-4 py-3 font-medium text-right">Action</th>
                            </tr>
                        </thead>
                        <tbody>${historyRows}</tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    document.getElementById('main-content').innerHTML = html;
    renderInvoicePreviewBody(calc);
}
