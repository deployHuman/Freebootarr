import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyRuntime } from "../src/runtime.js";

test("a plain Linux container is a container but not Docker Desktop", () => {
  const runtime = classifyRuntime({
    mounts: "overlay / overlay rw,relatime,lowerdir=/var/lib/docker/overlay2/abc\nproc /proc proc rw 0 0\n",
    dockerEnv: true,
  });
  assert.equal(runtime.container, true);
  assert.equal(runtime.dockerDesktop, false);
  assert.deepEqual(runtime.evidence, []);
});

test("Docker Desktop's fakeowner and host_mark mounts are named", () => {
  const runtime = classifyRuntime({
    mounts:
      "overlay / overlay rw,lowerdir=/var/lib/desktop-containerd/daemon/snapshots/1/fs\n" +
      "/run/host_mark/home /data fakeowner rw 0 0\n" +
      "/run/host_mark/mnt/nas /music fakeowner ro 0 0\n",
    dockerEnv: true,
  });
  assert.equal(runtime.container, true);
  assert.equal(runtime.dockerDesktop, true);
  assert.ok(runtime.evidence.includes("fakeowner mount"));
  assert.ok(runtime.evidence.includes("/run/host_mark mount"));
  assert.ok(runtime.evidence.includes("desktop-containerd overlay"));
});

test("gRPC FUSE is only Desktop when the container marker is present", () => {
  const fuse = "fuse.grpcfuse /Users/user/media fuse.grpcfuse ro 0 0\n";
  assert.equal(classifyRuntime({ mounts: fuse, dockerEnv: false }).dockerDesktop, false);
  const desktop = classifyRuntime({ mounts: fuse, dockerEnv: true });
  assert.equal(desktop.dockerDesktop, true);
  assert.ok(desktop.evidence.includes("Docker Desktop FUSE mount"));
});

test("a bare host is neither a container nor Desktop", () => {
  const runtime = classifyRuntime({
    mounts: "/dev/sda1 / ext4 rw,relatime 0 0\n",
    dockerEnv: false,
  });
  assert.equal(runtime.container, false);
  assert.equal(runtime.dockerDesktop, false);
});
