#!/bin/sh
# Stands in for the claw command where only the mod's own memory matters: an issue without comments.
case "$*" in
*/comments*) echo '[]' ;;
*) echo '{"updated_at":"2026-12-28T00:00:00Z"}' ;;
esac
