import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseExport, PARSER_VERSION } from "../dist/history/importer.js";

const parse = text => parseExport(Buffer.from(text), "Asia/Taipei");

test("tab export retains multiline and repeated same-minute occurrences", () => {
  const result = parseExport(readFileSync(new URL("./fixtures/line-mobile-tab.txt", import.meta.url)), "Asia/Taipei");
  assert.equal(result.format, "line-date-tab-24h");
  assert.equal(result.messages.length, 6);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.messages.map(message => message.ordinal), [0, 1, 2, 3, 4, 5]);
  assert.equal(result.messages[0].text, "First line\nSecond line\n\nFourth line");
  assert.equal(result.messages[0].timestamp, Date.parse("2024-01-02T09:10:00+08:00"));
  assert.equal(result.messages[0].timePrecision, "minute");
  assert.equal(result.messages[1].timestamp, result.messages[2].timestamp);
  assert.equal(result.messages[1].text, result.messages[2].text);
  assert.equal(result.messages[3].contentType, "attachment_placeholder");
  assert.equal(result.messages[3].text, "[照片]");
  assert.equal(result.messages[5].contentType, "attachment_placeholder");
  assert.equal(PARSER_VERSION, 'line-txt-tab/2');
});

test("raw records preserve original CRLF while parsed multiline text uses newlines", () => {
  const result = parse("2024/01/02\r\n09:10\tAlex\tone\r\ntwo\r\n\r\n09:11\tBlair\tthree\r\n");
  assert.equal(result.messages[0].raw, "09:10\tAlex\tone\r\ntwo\r\n\r\n");
  assert.equal(result.messages[0].text, "one\ntwo\n");
  assert.equal(result.messages[1].text, "three");
});

test("strict UTF-8 and UTF-16LE BOM decoding does not replace corrupt evidence", () => {
  const source = "2024/01/02\n09:10\tAlex\t你好\n";
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source, "utf16le")]);
  assert.equal(parseExport(utf16, "Asia/Taipei").messages[0].text, "你好");
  assert.equal(parseExport(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(source)]), "Asia/Taipei").messages[0].text, "你好");
  assert.throws(() => parseExport(Buffer.from([0xc0, 0xff]), "Asia/Taipei"), /invalid_text_encoding/);
  assert.throws(() => parseExport(Buffer.from([0xff, 0xfe, 0x00, 0xd8]), "Asia/Taipei"), /invalid_text_encoding/);
  assert.throws(() => parseExport(Buffer.from([0xfe, 0xff, 0, 0]), "Asia/Taipei"), /unsupported_encoding/);
  assert.throws(() => parseExport(Buffer.from([0, 0x61]), "Asia/Taipei"), /unsupported_text_encoding/);
});

test("invalid or missing calendar/time facts remain null with issues", () => {
  const missing = parse("09:10\tAlex\twithout date\n");
  assert.equal(missing.messages[0].timestamp, null);
  assert.deepEqual(missing.messages[0].issues, ["missing_date_header"]);
  const invalid = parse("2024/02/31\n09:10\tAlex\tbad date\n2024/02/29\n25:61\tAlex\tbad time\n");
  assert.equal(invalid.messages[0].contentType, "unsupported");
  assert.equal(invalid.messages[1].timestamp, null);
  assert.equal(invalid.messages[2].timestamp, null);
  assert.ok(invalid.messages[2].issues.includes("invalid_date_or_time"));
});

test("time zone is explicit and DST gaps/ambiguities do not select an invented instant", () => {
  const ny = parseExport(Buffer.from("2024/03/10\n02:30\tAlex\tgap\n2024/11/03\n01:30\tAlex\tambiguous\n03:30\tAlex\tknown\n"), "America/New_York");
  assert.equal(ny.messages[0].timestamp, null);
  assert.ok(ny.messages[0].issues.includes("nonexistent_local_time"));
  assert.equal(ny.messages[1].timestamp, null);
  assert.ok(ny.messages[1].issues.includes("ambiguous_local_time"));
  assert.equal(ny.messages[2].timestamp, Date.parse("2024-11-03T03:30:00-05:00"));
  assert.throws(() => parseExport(Buffer.from(""), "Invalid/Zone"), /invalid_time_zone/);
});

test("unsupported records are preserved and not attributed to an adjacent sender", () => {
  const result = parse("unknown preamble\n2024/01/02\n09:10\tAlex\thi\n09:11\tBlair joined\n[2024/01/02, 09:12:00] Blair: other export grammar\n");
  assert.equal(result.messages.length, 4);
  assert.equal(result.messages[0].contentType, "unsupported");
  assert.equal(result.messages[1].text, "hi");
  assert.equal(result.messages[2].sender, null);
  assert.equal(result.messages[2].contentType, "unsupported");
  assert.match(result.messages[3].raw, /other export grammar/);
  assert.equal(result.messages[3].contentType, "unsupported");
  assert.equal(parse("[2024/01/02, 09:12:00] Blair: unsupported\n").format, "unsupported");
});

test("unsupported date boundaries cannot silently reuse the previous day's date", () => {
  for (const boundary of ['2024/01.03', '2024-01-03', '2024年01月03日']) {
    const result = parse(`2024/01/02\n09:10\tAlex\tknown day\n${boundary}\n09:11\tBlair\tunknown day\n`);
    assert.equal(result.messages[1].contentType, 'unsupported');
    assert.equal(result.messages[1].raw, boundary + '\n');
    assert.equal(result.messages[2].timestamp, null);
    assert.deepEqual(result.messages[2].issues, ['missing_date_header']);
  }
});

test("date-like multiline content is retained explicitly when it lacks a time-record boundary", () => {
  const result = parse('2024/01/02\n09:10\tAlex\tPossible meeting dates:\n2024/01/03\nPlease choose one.\n09:11\tBlair\tdate uncertain now\n');
  assert.equal(result.messages[1].text, '2024/01/03');
  assert.equal(result.messages[1].raw, '2024/01/03\n');
  assert.equal(result.messages[1].contentType, 'unsupported');
  assert.deepEqual(result.messages[1].issues, ['ambiguous_date_header']);
  assert.equal(result.messages.at(-1).timestamp, null);
  // A real header can precede an unsupported time-stamped system event.
  const system = parse('2024/01/02\n09:10\tBlair joined\n09:11\tAlex\thi\n');
  assert.equal(system.messages[0].contentType, 'unsupported');
  assert.equal(system.messages[1].timestamp, Date.parse('2024-01-02T09:11:00+08:00'));
});

test("minute timestamps resolve to the beginning of the local minute with historical second offsets", () => {
  const result = parseExport(Buffer.from('1900/01/02\n09:10\tAlex\thistorical\n'), 'Europe/Paris');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(result.messages[0].timestamp).map(p => [p.type, p.value]));
  assert.equal(parts.hour, '09');
  assert.equal(parts.minute, '10');
  assert.equal(parts.second, '00');
});
