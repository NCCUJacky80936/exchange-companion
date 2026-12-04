#!/usr/bin/env python3
"""Project authorized Gmail archive matches into private Telegram action rows."""

import argparse
from datetime import date
import json
import os
from pathlib import Path
import re
from urllib.request import Request, urlopen
from uuid import UUID


ENTRY = re.compile(
    r"^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) - ([^\n]*)\n\n"
    r"- From: ([^\n]*)\n- To: ([^\n]*)\n(?:- Cc: [^\n]*\n)?"
    r"- Gmail: (https://mail\.google\.com/mail/#all/[a-f0-9]+)\n"
    r"- Attachments: [^\n]*\n\n```text\n(.*?)\n```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
ADDRESS = re.compile(r"[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}", re.IGNORECASE)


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
        matches = []
        for match in ENTRY.finditer(filename.read_text(encoding="utf-8")):
            timestamp, subject, from_header, to_header, _, _ = match.groups()
            if (first <= date.fromisoformat(timestamp[:10]) <= last
                    and sender in ADDRESS.findall(from_header.lower())
                    and recipient in ADDRESS.findall(to_header.lower())
                    and subject_pattern.search(subject)):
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
        content = f"{subject}\n{body}"
        for state in ("cancelled", "done"):
            if rule.get(state + "Pattern") and re.search(rule[state + "Pattern"], content, re.IGNORECASE):
                action["status"] = state
                break
        if rule.get("deadlinePattern"):
            deadlines = {
                (match["date"], match.groupdict().get("time"))
                for match in re.finditer(rule["deadlinePattern"], content, re.IGNORECASE)
            }
            dates = {day for day, _ in deadlines}
            if len(dates) == 1:
                try:
                    action["dueDate"] = date.fromisoformat(dates.pop()).isoformat()
                except ValueError:
                    pass
                if "dueDate" in action and len(deadlines) == 1:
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
            user_id = str(UUID(config["ownerId"]))
            for row in actions:
                row["user_id"] = user_id
            base = os.environ["EXCHANGE_SUPABASE_URL"].rstrip("/")
            if not re.fullmatch(r"https://[a-z0-9-]+\.supabase\.co", base):
                raise ValueError("Invalid Supabase API URL")
            key = os.environ["EXCHANGE_SUPABASE_SERVER_KEY"]
            headers = {
                "apikey": key, "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=minimal",
            }
            if not key.startswith("sb_secret_"):
                headers["Authorization"] = f"Bearer {key}"
            request = Request(f"{base}/rest/v1/telegram_itinerary_email_actions?on_conflict=user_id,id",
                              json.dumps(actions).encode(), headers, method="POST")
            with urlopen(request, timeout=15):
                pass
        print(f"{'Synced' if args.apply else 'Matched'} {len(actions)} authorized Gmail action(s).")
    except (OSError, KeyError, ValueError, re.error):
        parser.exit(1, "Gmail action sync failed. Check the archive, private rules and server configuration.\n")


if __name__ == "__main__":
    main()
