package main

import (
	"encoding/json"
	"net/http"
)

func showUser(w http.ResponseWriter, r *http.Request) {
	if r.PathValue("id") != "1" {
		http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"id": 1, "name": "Ada"})
}

func createUser(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(map[string]any{"id": 2})
}
