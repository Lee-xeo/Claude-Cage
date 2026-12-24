package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/instances"
)

func runInstanceCommand(args []string) int {
	current := os.Getenv(cage.ConfigEnv)
	if current == "" {
		current = filepath.Join(instances.DefaultRootDir(), "config.json")
	}
	current, _ = filepath.Abs(current)
	root := instances.RegistryRoot(filepath.Dir(current))
	if len(args) == 0 || args[0] == "list" {
		items, err := instances.List(root, current)
		if err != nil {
			return fail(err)
		}
		for _, inst := range items {
			state := "stopped"
			if inst.Running {
				state = "running"
			}
			marker := " "
			if inst.Current {
				marker = "*"
			}
			fmt.Printf("%s %-16s %-8s %s  %s\n", marker, inst.ID, state, inst.Name, inst.ConfigPath)
		}
		return 0
	}
	switch args[0] {
	case "new":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: cage instance new <name> [description]")
			return 2
		}
		desc := ""
		if len(args) >= 3 {
			desc = args[2]
		}
		inst, err := instances.Create(root, args[1], desc)
		if err != nil {
			return fail(err)
		}
		fmt.Printf("Created instance %s (%s)\nConfig: %s\n", inst.ID, inst.Name, inst.ConfigPath)
		return 0
	case "launch":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: cage instance launch <id>")
			return 2
		}
		inst, ok, err := instances.Get(root, args[1], current)
		if err != nil {
			return fail(err)
		}
		if !ok {
			fmt.Fprintf(os.Stderr, "instance %q not found\n", args[1])
			return 1
		}
		exe, err := os.Executable()
		if err != nil {
			return fail(err)
		}
		cmd := exec.Command(exe, "desktop")
		cmd.Env = append(os.Environ(), cage.ConfigEnv+"="+inst.ConfigPath)
		if err := cmd.Start(); err != nil {
			return fail(err)
		}
		fmt.Printf("Launched instance %s (%s)\n", inst.ID, inst.ConfigPath)
		return 0
	case "remove":
		if len(args) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: cage instance remove <id> [--purge]")
			return 2
		}
		purge := len(args) >= 3 && args[2] == "--purge"
		if err := instances.Remove(root, args[1], current, purge); err != nil {
			return fail(err)
		}
		fmt.Printf("Removed instance %s\n", args[1])
		return 0
	default:
		fmt.Fprintln(os.Stderr, "Usage: cage instance list|new <name>|launch <id>|remove <id> [--purge]")
		return 2
	}
}
