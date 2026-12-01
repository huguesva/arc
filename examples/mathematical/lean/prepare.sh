#!/bin/bash
set -euo pipefail
# ARC runs its frozen verifier after this script, from a fresh source extraction.
# This step may prepare disposable data, but cannot change the checked proof snapshot.
true
