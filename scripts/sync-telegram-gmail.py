#!/usr/bin/env python3
"""Project authorized Gmail archive matches into private Telegram action rows."""

import argparse
from datetime import date
import json
from pathlib import Path
import re
from urllib.request import Request, urlopen


ENTRY = re.compile(
    r"^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) - ([^\n]*)\n\n"
    r"- From: ([^\n]*)\n- To: ([^\n]*)\n(?:- Cc: [^\n]*\n)?"
    r"- Gmail: (https://mail\.google\.com/mail/#all/[a-f0-9]+)\n"
    r"- Attachments: [^\n]*\n\n```text\n(.*?)\n```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
GERMAN_MONTHS = {
    month: index for index, month in enumerate(
        ("januar", "februar", "märz", "april", "mai", "juni",
         "juli", "august", "september", "oktober", "november", "dezember"), 1)
}
ADDRESS = re.compile(r"[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}", re.IGNORECASE)


def deadline_date(match):
    parts = match.groupdict()
    try:
        if parts.get("date"):
            return date.fromisoformat(parts["date"]).isoformat()
        month = parts["month"].lower()
        month_number = int(month) if month.isdigit() else GERMAN_MONTHS[month]
        return date(int(parts["year"]), month_number, int(parts["day"])).isoformat()
    except (AttributeError, KeyError, TypeError, ValueError):
        return None


def build_actions(root, rules):
    actions = []
    ids = set()
    for rule in rules:
        rule_id = rule["id"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", rule_id) or rule_id in ids:
            raise ValueError("Invalid or duplicate Gmail rule ID")
        ids.add(rule_id)
        filename = (root / rule["archive"]).resolve()
        if not filename.is_relative_to(root) or filename.suffix != ".md":
            raise ValueError("Archive must be a Markdown file inside the authorized directory")
        sender, recipient = rule["sender"].lower(), rule["recipient"].lower()
        if not ADDRESS.fullmatch(sender) or not ADDRESS.fullmatch(recipient):
            raise ValueError("An exact sender and recipient are required")
        first, last = date.fromisoformat(rule["after"]), date.fromisoformat(rule["through"])
        if first > last:
            raise ValueError("Invalid date range")
        subject_pattern = re.compile(rule["subjectPattern"], re.IGNORECASE)
        body_pattern = re.compile(rule["bodyPattern"], re.IGNORECASE) if rule.get("bodyPattern") else None
        matches = []
        for match in ENTRY.finditer(filename.read_text(encoding="utf-8")):
            timestamp, subject, from_header, to_header, _, body = match.groups()
            if (first <= date.fromisoformat(timestamp[:10]) <= last
                    and sender in ADDRESS.findall(from_header.lower())
                    and recipient in ADDRESS.findall(to_header.lower())
                    and subject_pattern.search(subject)
                    and (not body_pattern or body_pattern.search(body))):
                matches.append(match)
        if not matches:
            continue
        _, subject, _, _, original, body = max(matches, key=lambda match: match[1]).groups()
        if not rule["title"].strip() or not rule["instruction"].strip():
            raise ValueError("Title and action instructions are required")
        account_link = original.replace("/mail/#all/", f"/mail/u/{recipient}/#all/")
        action = {"title": rule["title"], "instruction": rule["instruction"], "emailUrl": account_link}
        if rule.get("ref"):
            action["ref"] = rule["ref"]
        if rule.get("aliases"):
            action["aliases"] = rule["aliases"]
        content = f"{subject}\n{body}"
        for state in ("cancelled", "done"):
            if rule.get(state + "Pattern") and re.search(rule[state + "Pattern"], content, re.IGNORECASE):
                action["status"] = state
                break
        if rule.get("deadlinePattern"):
            deadlines = {
                (deadline_date(match), match.groupdict().get("time"))
                for match in re.finditer(rule["deadlinePattern"], content, re.IGNORECASE)
            }
            dates = {day for day, _ in deadlines}
            if len(dates) == 1 and None not in dates:
                action["dueDate"] = dates.pop()
                if len(deadlines) == 1:
                    time = next(iter(deadlines))[1]
                    if time and re.fullmatch(r"(?:[01]?[0-9]|2[0-3]):[0-5][0-9]", time):
                        action["dueAt"] = time
                        if rule.get("timeZone"):
                            action["timeZone"] = rule["timeZone"]
        actions.append({"id": rule_id, "action": action})
    return actions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive-root", required=True, type=Path)
    parser.add_argument("--rules", required=True, type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        config = json.loads(args.rules.read_text(encoding="utf-8"))
        actions = build_actions(args.archive_root.resolve(), config["rules"])
        if args.apply and actions:
            base = config["supabaseUrl"].rstrip("/")
            token = config["syncToken"]
            if not re.fullmatch(r"https://[a-z0-9-]+\.supabase\.co", base) or not re.fullmatch(r"[a-f0-9]{64}", token):
                raise ValueError("Invalid Supabase API configuration")
            headers = {"X-Itinerary-Gmail-Token": token, "Content-Type": "application/json"}
            request = Request(f"{base}/functions/v1/telegram-itinerary-tick/gmail",
                              json.dumps(actions).encode(), headers, method="POST")
            with urlopen(request, timeout=15):
                pass
        print(f"{'Synced' if args.apply else 'Matched'} {len(actions)} authorized Gmail action(s).")
    except (OSError, KeyError, ValueError, re.error):
        parser.exit(1, "Gmail action sync failed. Check the archive, private rules and server configuration.\n")


if __name__ == "__main__":
    main()
