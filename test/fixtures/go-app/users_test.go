package main

// Test files are skipped by discovery: this route must not be proposed.
func init() { _ = "r.GET(\"/from-a-test\")" }
