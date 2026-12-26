#!/bin/bash
# Prints the id of each job in a workflow run that no runner took: it ended with no step run, no
# runner, and GitHub's own note saying so. A job without that note is not printed, whatever else
# is true of it: one that ran and failed, one a person cancelled before it started.
#
#   jobs-no-runner-took.sh OWNER/REPO RUN_ID
set -euo pipefail
REPO=$1
RUN=$2
candidates=$(gh api "repos/$REPO/actions/runs/$RUN/jobs?per_page=100" \
  -q '.jobs[] | select(.status == "completed" and .conclusion != "success" and .conclusion != "skipped") | select((.steps | length) == 0 and ((.runner_id // 0) == 0)) | .id')
for job in $candidates; do
  said=$(gh api "repos/$REPO/check-runs/$job/annotations" -q '[.[] | select(.message | test("not acquired by Runner"))] | length')
  if [ "$said" -gt 0 ]; then echo "$job"; fi
done
