/** Formula engine checks. Run: npm run test:logic */
import assert from "node:assert/strict";
import {
  E, Evaluator, adjustRefs, cellKey, colToLabel, formatValue, isErr, labelToCol, parseAddress, shiftFormula, type CellValue, type Resolver,
} from "../src/lib/sheet/formula";

function sheet(data: Record<string, Record<string, string>>, current = "Sheet1") {
  const resolver: Resolver = {
    raw: (s, c, r) => data[s]?.[cellKey(c, r)],
    hasSheet: (n) => n in data,
  };
  return (cell: string, name = current): CellValue => {
    const a = parseAddress(cell)!;
    return new Evaluator(resolver).value(name, a.col, a.row);
  };
}
const show = (v: CellValue) => (isErr(v) ? v.code : v);

// addresses
assert.equal(colToLabel(0), "A");
assert.equal(colToLabel(25), "Z");
assert.equal(colToLabel(26), "AA");
assert.equal(colToLabel(701), "ZZ");
assert.equal(labelToCol("AB"), 27);
assert.deepEqual(parseAddress("$B$3"), { col: 1, row: 2, absCol: true, absRow: true });
assert.equal(parseAddress("A0"), null);

const v = sheet({
  Sheet1: {
    A1: "10", A2: "20", A3: "30", A4: "text", A5: "",
    B1: "=A1+A2", B2: "=SUM(A1:A3)", B3: "=AVERAGE(A1:A3)", B4: "=MIN(A1:A3)", B5: "=MAX(A1:A3)",
    C1: "=A1*2+3", C2: "=(1+2)*3", C3: "=2^3^2", C4: "=-A1", C5: "=50%", C6: "=A1/0", C7: "=A4+1", C8: "=1/3",
    D1: '="Hello "&"World"', D2: "=A1&A2", D3: '=UPPER("abc")', D4: '=LEN("héllo")', D5: '=LEFT("abcdef",2)&RIGHT("abcdef",3)', D6: '=MID("abcdef",2,3)',
    D7: '=SUBSTITUTE("a-b-c","-","+")', D8: '=TRIM("  a   b ")', D9: '=PROPER("hello wORLD")', D10: '=FIND("c","abc")',
    E1: "=IF(A1>5,\"big\",\"small\")", E2: "=IF(A1>50,1)", E3: "=AND(A1>1,A2>1)", E4: "=OR(A1>100,A2>100)", E5: "=NOT(A1>100)",
    E6: '=IFERROR(A1/0,"oops")', E7: "=IFERROR(A1,\"oops\")",
    F1: "=COUNT(A1:A5)", F2: "=COUNTA(A1:A5)", F3: "=COUNTBLANK(A1:A5)", F4: '=COUNTIF(A1:A3,">15")', F5: '=SUMIF(A1:A3,">15")', F6: '=SUMIF(A1:A3,">15",A1:A3)',
    F7: '=AVERAGEIF(A1:A3,"<=20")', F8: '=COUNTIF(A1:A5,"tex*")', F9: "=SUMPRODUCT(A1:A3,A1:A3)", F10: "=MEDIAN(A1:A3,5)",
    G1: "=ROUND(2.567,2)", G2: "=ROUND(-2.5)", G3: "=ROUNDUP(2.1,0)", G4: "=ROUNDDOWN(2.9,0)", G5: "=INT(-1.5)", G6: "=MOD(-3,5)", G7: "=POWER(2,10)", G8: "=SQRT(16)", G9: "=SQRT(-1)", G10: "=ABS(-4)",
    H1: "Apple", H2: "Banana", H3: "Cherry", I1: "1", I2: "2", I3: "3",
    H5: '=VLOOKUP("Banana",H1:I3,2,FALSE)', H6: '=VLOOKUP("Zed",H1:I3,2,FALSE)', H7: "=INDEX(I1:I3,2)", H8: '=MATCH("Cherry",H1:H3,0)', H9: "=INDEX(H1:I3,3,2)",
    J1: "=J2", J2: "=J1", J3: "=J3+1", J4: "=NOPE(1)", J5: "=A1+", J6: "=SUM(A1:A3", J7: "=Sheet2!A1*2", J8: "=Missing!A1", J9: "='My Sheet'!A1+1",
    K1: "=DATE(2024,2,29)", K2: "=YEAR(K1)", K3: "=MONTH(K1)", K4: "=DAY(K1)", K5: '=TEXT(1234.5,"#,##0.00")', K6: '=TEXT(0.256,"0.0%")', K7: "=SUM(A1:A3)+SUM(B1:B2)",
    L1: "=TRUE", L2: "=A1=10", L3: '="a"="A"', L4: "=A1<>10", L5: "=1<2", L6: '=ISNUMBER(A1)&ISTEXT(A4)&ISBLANK(A5)', L7: "=SUM(A1,5,A2)", L8: '=VALUE("12")+1',
  },
  Sheet2: { A1: "21" },
  "My Sheet": { A1: "99" },
});
const cases: [string, unknown][] = [
  ["B1", 30], ["B2", 60], ["B3", 20], ["B4", 10], ["B5", 30],
  ["C1", 23], ["C2", 9], ["C3", 64], ["C4", -10], ["C5", 0.5], ["C6", "#DIV/0!"], ["C7", "#VALUE!"],
  ["D1", "Hello World"], ["D2", "1020"], ["D3", "ABC"], ["D4", 5], ["D5", "abdef"], ["D6", "bcd"], ["D7", "a+b+c"], ["D8", "a b"], ["D9", "Hello World"], ["D10", 3],
  ["E1", "big"], ["E2", false], ["E3", true], ["E4", false], ["E5", true], ["E6", "oops"], ["E7", 10],
  ["F1", 3], ["F2", 4], ["F3", 1], ["F4", 2], ["F5", 50], ["F6", 50], ["F7", 15], ["F8", 1], ["F9", 1400], ["F10", 15],
  ["G1", 2.57], ["G2", -3], ["G3", 3], ["G4", 2], ["G5", -2], ["G6", 2], ["G7", 1024], ["G8", 4], ["G9", "#NUM!"], ["G10", 4],
  ["H5", 2], ["H6", "#N/A"], ["H7", 2], ["H8", 3], ["H9", 3],
  ["J1", "#CIRC!"], ["J2", "#CIRC!"], ["J3", "#CIRC!"], ["J4", "#NAME?"], ["J5", "#ERROR!"], ["J6", "#ERROR!"], ["J7", 42], ["J8", "#REF!"], ["J9", 100],
  ["K2", 2024], ["K3", 2], ["K4", 29], ["K5", "1,234.50"], ["K6", "25.6%"], ["K7", 150],
  ["L1", true], ["L2", true], ["L3", true], ["L4", false], ["L5", true], ["L6", "TRUETRUETRUE"], ["L7", 35], ["L8", 13],
];
// C3: 2^3^2 is left-associative here (like Excel): (2^3)^2 = 64
for (const [cell, want] of cases) assert.equal(show(v(cell)), want, `${cell}`);
assert.ok(Math.abs((v("C8") as number) - 1 / 3) < 1e-12);

// number display
assert.equal(formatValue(1234.5, "number"), "1,234.50");
assert.equal(formatValue(0.125, "percent"), "12.5%");
assert.equal(formatValue(-5, "usd"), "-$5.00");
assert.equal(formatValue(1234567.8, "inr"), "₹12,34,567.80");
assert.equal(formatValue(45322, "date"), "2024-01-31");
assert.equal(formatValue(0.1 + 0.2), "0.3");
assert.equal(formatValue(E.DIV0), "#DIV/0!");
assert.equal(formatValue(null), "");
assert.equal(formatValue(true), "TRUE");

// copy / fill: relative refs move, $ refs stay
assert.equal(shiftFormula("=A1+B$2+$C3", 1, 1), "=B2+C$2+$C4");
assert.equal(shiftFormula("=SUM(A1:A3)", 0, 1), "=SUM(B1:B3)");
assert.equal(shiftFormula("=A1", -1, 0), "=#REF!");
assert.equal(shiftFormula("plain", 1, 1), "plain");
assert.equal(shiftFormula('="A1"&A1', 1, 0), '="A1"&A2', "text inside quotes is untouched");

// row/column insert & delete adjust references
assert.equal(adjustRefs("=A1+A5", "row", 2, 1), "=A1+A6");
assert.equal(adjustRefs("=SUM(A1:A5)", "row", 2, 1), "=SUM(A1:A6)");
assert.equal(adjustRefs("=A1+A5", "row", 2, -1), "=A1+A4");
assert.equal(adjustRefs("=A3+A1", "row", 2, -1), "=#REF!+A1", "deleting a referenced row gives #REF!");
assert.equal(adjustRefs("=B1+C1", "col", 1, 1), "=C1+D1");
assert.equal(adjustRefs("=Sheet2!A5+A5", "row", 2, 1), "=Sheet2!A5+A6", "other sheets are not touched");

console.log("formula engine: ALL PASSED");
