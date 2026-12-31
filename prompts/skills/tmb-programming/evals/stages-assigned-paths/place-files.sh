#!/usr/bin/env bash
set -eu
mkdir -p checkout-fixture
echo 'quantity=1' > checkout-fixture/cart.txt
git add -- checkout-fixture/cart.txt
git config --local user.name tmb
git config --local user.email tmb@localhost
git commit -qm 'Scaffold scoped staging fixture'
echo 'Draft release notes' > checkout-fixture/notes.txt
