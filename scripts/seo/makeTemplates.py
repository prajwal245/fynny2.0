"""Builds the two downloadable templates the blog posts link to. Run: python3 scripts/seo/makeTemplates.py
Every total is a formula. Figures in the sample data are made up for illustration and are labelled as such in the sheet."""
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

INPUT = PatternFill("solid", fgColor="FFF2CC")
HEAD = PatternFill("solid", fgColor="E7DDC8")
BOLD = Font(bold=True)
NOTE = Font(italic=True, color="666666")
INR = '#,##0.00;[Red]-#,##0.00'
thin = Side(style="thin", color="BBBBBB")

def widths(ws, ws_widths):
    for i, w in enumerate(ws_widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w

def head(ws, row, labels):
    for c, t in enumerate(labels, 1):
        cell = ws.cell(row=row, column=c, value=t)
        cell.font = BOLD
        cell.fill = HEAD
        cell.alignment = Alignment(wrap_text=True, vertical="center")

# ---------- 1. monthly MIS ----------
wb = Workbook()
ws = wb.active
ws.title = "Profit and loss"
ws["A1"] = "Monthly MIS: profit and loss (made-up sample figures: replace the yellow cells with the client's)"
ws["A1"].font = Font(bold=True, size=13)
ws["A2"] = "Yellow cells are inputs. Everything else is a formula. Amounts in rupees."
ws["A2"].font = NOTE
head(ws, 4, ["Line", "This month", "Last month", "Change", "Change %"])
rows = [
    ("Revenue", 1250000, 1180000, "in"),
    ("Cost of goods sold", 640000, 610000, "out"),
    ("Salaries and wages", 210000, 205000, "out"),
    ("Rent", 60000, 60000, "out"),
    ("Professional and other fees", 45000, 30000, "out"),
    ("Utilities and communication", 28000, 26500, "out"),
    ("Bank charges and interest", 12500, 11800, "out"),
]
r = 5
for name, a, b, _ in rows:
    ws.cell(row=r, column=1, value=name)
    for c, v in ((2, a), (3, b)):
        cell = ws.cell(row=r, column=c, value=v)
        cell.fill = INPUT
        cell.number_format = INR
    ws.cell(row=r, column=4, value=f"=B{r}-C{r}").number_format = INR
    ws.cell(row=r, column=5, value=f'=IF(C{r}=0,"",D{r}/C{r})').number_format = "0.0%"
    r += 1
last = r - 1
ws.cell(row=r, column=1, value="Total expenses").font = BOLD
for c, col in ((2, "B"), (3, "C"), (4, "D")):
    ws.cell(row=r, column=c, value=f"=SUM({col}6:{col}{last})").number_format = INR
    ws.cell(row=r, column=c).font = BOLD
ws.cell(row=r, column=5, value=f'=IF(C{r}=0,"",D{r}/C{r})').number_format = "0.0%"
exp = r
r += 1
ws.cell(row=r, column=1, value="Net profit").font = BOLD
for c, col in ((2, "B"), (3, "C")):
    ws.cell(row=r, column=c, value=f"={col}5-{col}{exp}").number_format = INR
    ws.cell(row=r, column=c).font = BOLD
ws.cell(row=r, column=4, value=f"=B{r}-C{r}").number_format = INR
ws.cell(row=r, column=5, value=f'=IF(C{r}=0,"",D{r}/C{r})').number_format = "0.0%"
net = r
r += 1
ws.cell(row=r, column=1, value="Net margin")
for c, col in ((2, "B"), (3, "C")):
    ws.cell(row=r, column=c, value=f'=IF({col}5=0,"",{col}{net}/{col}5)').number_format = "0.0%"
widths(ws, [34, 16, 16, 16, 12])

cs = wb.create_sheet("Cash and bank")
cs["A1"] = "Cash and bank position (made-up sample figures)"
cs["A1"].font = Font(bold=True, size=13)
head(cs, 3, ["Line", "Amount"])
cash = [("Opening bank balance", 845000), ("Money in (receipts)", 1190000), ("Money out (payments)", 1020000)]
for i, (n, v) in enumerate(cash, 4):
    cs.cell(row=i, column=1, value=n)
    c = cs.cell(row=i, column=2, value=v)
    c.fill = INPUT
    c.number_format = INR
cs.cell(row=7, column=1, value="Closing bank balance (opening + in - out)").font = BOLD
cs.cell(row=7, column=2, value="=B4+B5-B6").number_format = INR
cs.cell(row=7, column=2).font = BOLD
cs.cell(row=8, column=1, value="Closing balance per bank statement")
c = cs.cell(row=8, column=2, value=1015000)
c.fill = INPUT
c.number_format = INR
cs.cell(row=9, column=1, value="Difference to explain (should be nil)").font = BOLD
cs.cell(row=9, column=2, value="=B7-B8").number_format = INR
cs["A11"] = "A MIS is only as good as the bank reconciliation behind it: if the difference is not nil, reconcile first."
cs["A11"].font = NOTE
widths(cs, [46, 18])

def ageing(title, data, name):
    a = wb.create_sheet(name)
    a["A1"] = f"{title} ageing (made-up sample figures)"
    a["A1"].font = Font(bold=True, size=13)
    a["A2"] = "Enter each open invoice with its invoice date. Days outstanding and the bucket are formulas, from the report date in B3."
    a["A2"].font = NOTE
    a["A3"] = "Report date"
    d = a["B3"]
    d.value = "=DATE(2026,11,30)"
    d.number_format = "dd-mmm-yyyy"
    d.fill = INPUT
    head(a, 5, ["Party", "Invoice no.", "Invoice date", "Amount", "Days outstanding", "Bucket"])
    import datetime
    for i, (p, n, dt, amt) in enumerate(data, 6):
        a.cell(row=i, column=1, value=p).fill = INPUT
        a.cell(row=i, column=2, value=n).fill = INPUT
        x = a.cell(row=i, column=3, value=dt)
        x.number_format = "dd-mmm-yyyy"
        x.fill = INPUT
        y = a.cell(row=i, column=4, value=amt)
        y.number_format = INR
        y.fill = INPUT
        a.cell(row=i, column=5, value=f"=$B$3-C{i}")
        a.cell(row=i, column=6, value=f'=IF(E{i}<=30,"0-30",IF(E{i}<=60,"31-60","Over 60"))')
    end = 5 + len(data)
    s = end + 2
    head(a, s, ["Bucket", "Amount", "Share"])
    for j, b in enumerate(["0-30", "31-60", "Over 60"], s + 1):
        a.cell(row=j, column=1, value=b)
        a.cell(row=j, column=2, value=f'=SUMIF($F$6:$F${end},A{j},$D$6:$D${end})').number_format = INR
        a.cell(row=j, column=3, value=f'=IF($B${s+4}=0,"",B{j}/$B${s+4})').number_format = "0.0%"
    a.cell(row=s + 4, column=1, value="Total").font = BOLD
    a.cell(row=s + 4, column=2, value=f"=SUM(B{s+1}:B{s+3})").number_format = INR
    a.cell(row=s + 4, column=2).font = BOLD
    a.cell(row=s + 5, column=1, value="Check: equals the list total")
    a.cell(row=s + 5, column=2, value=f'=IF(ROUND(B{s+4}-SUM(D6:D{end}),2)=0,"OK","Does not tie")')
    widths(a, [30, 14, 14, 16, 16, 12])

import datetime
ageing("Receivables", [("Rao Traders", "INV-1021", datetime.date(2026, 11, 14), 118000), ("Meera Textiles", "INV-0994", datetime.date(2026, 10, 12), 42000), ("Kumar Agencies", "INV-0951", datetime.date(2026, 8, 30), 65000), ("Sri Lakshmi Stores", "INV-1030", datetime.date(2026, 11, 24), 23600)], "Receivables")
ageing("Payables", [("Steel Suppliers Pvt Ltd", "B-4410", datetime.date(2026, 11, 8), 210000), ("City Power", "ELEC-11", datetime.date(2026, 11, 20), 18400), ("Print Hub", "PH-872", datetime.date(2026, 9, 28), 9500)], "Payables")

cm = wb.create_sheet("Commentary")
cm["A1"] = "Commentary: three to five sentences the owner will read"
cm["A1"].font = Font(bold=True, size=13)
for i, t in enumerate(["What happened this month:", "What changed the most, and why:", "What to do about it:"], 3):
    cm.cell(row=i * 2 - 2, column=1, value=t).font = BOLD
    cm.cell(row=i * 2 - 1, column=1).fill = INPUT
cm.column_dimensions["A"].width = 100
cm["A9"] = "Prepared from reconciled books. A partner reviews and signs this before it goes to the client."
cm["A9"].font = NOTE
wb.save("public/templates/monthly-mis-template.xlsx")

# ---------- 2. bank reconciliation statement ----------
wb = Workbook()
ws = wb.active
ws.title = "Reconciliation statement"
ws["A1"] = "Bank reconciliation statement as on 30 November 2026 (made-up worked example)"
ws["A1"].font = Font(bold=True, size=13)
ws["A2"] = "Yellow cells are inputs; the totals are formulas. The two sides must end at the same figure."
ws["A2"].font = NOTE
head(ws, 4, ["Step", "Item", "Amount", "Reference"])
ws["A5"] = "A"; ws["B5"] = "Balance as per bank statement"; ws["C5"] = 1015000; ws["D5"] = "Statement closing balance"
ws["B6"] = "Add: deposits recorded in the books but not yet credited by the bank"
ws["B7"] = "  Cheque deposited 29-Nov, credited 02-Dec"; ws["C7"] = 85000; ws["D7"] = "Receipt 1187"
ws["B8"] = "  Cash deposit 30-Nov after cut-off"; ws["C8"] = 40000; ws["D8"] = "Receipt 1190"
ws["B9"] = "Total deposits in transit"; ws["C9"] = "=SUM(C7:C8)"
ws["B10"] = "Less: cheques issued and recorded in the books but not yet presented"
ws["B11"] = "  Cheque 004512 to Steel Suppliers, dated 28-Nov"; ws["C11"] = 210000; ws["D11"] = "Payment 2204"
ws["B12"] = "  Cheque 004513 to City Power, dated 29-Nov"; ws["C12"] = 18400; ws["D12"] = "Payment 2209"
ws["B13"] = "Total cheques not presented"; ws["C13"] = "=SUM(C11:C12)"
ws["B14"] = "Adjusted bank balance"; ws["C14"] = "=C5+C9-C13"
ws["A16"] = "B"; ws["B16"] = "Balance as per cash book (before adjustments)"; ws["C16"] = 916940; ws["D16"] = "Bank ledger in Tally or Zoho Books"
ws["B17"] = "Add: credits in the bank statement not yet in the books"
ws["B18"] = "  Interest credited by the bank, 30-Nov"; ws["C18"] = 4200; ws["D18"] = "Statement line"
ws["B19"] = "Total"; ws["C19"] = "=SUM(C18:C18)"
ws["B20"] = "Less: debits in the bank statement not yet in the books"
ws["B21"] = "  Bank charges, 30-Nov"; ws["C21"] = 590; ws["D21"] = "Statement line"
ws["B22"] = "  Loan EMI debited, 30-Nov"; ws["C22"] = 8950; ws["D22"] = "Statement line"
ws["B23"] = "Total"; ws["C23"] = "=SUM(C21:C22)"
ws["B24"] = "Adjusted book balance"; ws["C24"] = "=C16+C19-C23"
ws["B26"] = "Difference between the two adjusted balances (must be nil)"; ws["C26"] = "=ROUND(C14-C24,2)"
ws["B27"] = "Result"; ws["C27"] = '=IF(C26=0,"Reconciled","Not reconciled: find the difference")'
for rr in (5, 7, 8, 11, 12, 16, 18, 21, 22):
    ws.cell(row=rr, column=3).fill = INPUT
for rr in range(5, 28):
    ws.cell(row=rr, column=3).number_format = INR
for rr in (9, 13, 14, 19, 23, 24, 26, 27):
    ws.cell(row=rr, column=2).font = BOLD
    ws.cell(row=rr, column=3).font = BOLD
widths(ws, [6, 74, 18, 34])
ws["B29"] = "If the difference is not nil, the usual causes are a date difference, a bank charge or interest not booked, a duplicate entry, a transposed digit, or a split payment."
ws["B29"].font = NOTE
wb.save("public/templates/bank-reconciliation-statement-template.xlsx")

# ---------- 3. closing entries register ----------
wb = Workbook()
ws = wb.active
ws.title = "Closing entries register"
ws["A1"] = "Closing entries register (made-up sample rows: replace with the client's)"
ws["A1"].font = Font(bold=True, size=13)
ws["A2"] = "One row per entry. Debits must equal credits; the sheet flags any row that does not, and any row with no evidence or approver."
ws["A2"].font = NOTE
cols = ["Date", "Entry type", "Narration", "Debit ledger", "Credit ledger", "Debit amount", "Credit amount", "Evidence reference", "Prepared by", "Approved by", "Check"]
head(ws, 4, cols)
rows = [
    (datetime.date(2026, 11, 30), "Depreciation", "Monthly depreciation, machinery (illustrative)", "Depreciation", "Accumulated depreciation", 10000, 10000, "Asset register line 14", "Junior A", "Partner"),
    (datetime.date(2026, 11, 30), "Accrual", "Electricity for November, bill not yet received (illustrative)", "Electricity", "Outstanding expenses", 18400, 18400, "Meter reading 30-Nov", "Junior A", "Partner"),
    (datetime.date(2026, 11, 30), "Prepaid", "Insurance paid for 12 months, one month expensed (illustrative)", "Insurance", "Prepaid insurance", 2500, 2500, "Policy 5519", "Junior B", ""),
]
for i, row in enumerate(rows, 5):
    for c, v in enumerate(row, 1):
        cell = ws.cell(row=i, column=c, value=v)
        cell.fill = INPUT
        if c == 1:
            cell.number_format = "dd-mmm-yyyy"
        if c in (6, 7):
            cell.number_format = INR
    ws.cell(row=i, column=11, value=f'=IF(F{i}<>G{i},"Debit and credit differ",IF(OR(H{i}="",J{i}=""),"Missing evidence or approver","OK"))')
for i in range(8, 30):
    ws.cell(row=i, column=11, value=f'=IF(AND(F{i}="",G{i}=""),"",IF(F{i}<>G{i},"Debit and credit differ",IF(OR(H{i}="",J{i}=""),"Missing evidence or approver","OK")))')
ws.cell(row=31, column=5, value="Totals").font = BOLD
ws.cell(row=31, column=6, value="=SUM(F5:F29)").number_format = INR
ws.cell(row=31, column=7, value="=SUM(G5:G29)").number_format = INR
ws.cell(row=32, column=5, value="Difference (must be nil)").font = BOLD
ws.cell(row=32, column=6, value="=ROUND(F31-G31,2)").number_format = INR
widths(ws, [13, 14, 52, 22, 26, 14, 14, 24, 13, 13, 30])
wb.save("public/templates/closing-entries-register-template.xlsx")
print("saved")
