#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "storage.h"

/*
 * Shared faithful Pebble Persistent Storage fake for host C tests:
 * - Enforces PERSIST_DATA_MAX_LENGTH == 256 bytes per key
 * - Enforces total app persist capacity (4096 bytes)
 * - Tracks max key write size observed, total bytes used, and live key count
 */
#define MOCK_MAX_KEYS 64U
#define MOCK_TOTAL_CAPACITY 4096U

typedef struct {
  bool used;
  uint32_t key;
  size_t size;
  uint8_t data[STORAGE_MAX_KEY_BYTES];
} MockKeySlot;

typedef struct {
  MockKeySlot slots[MOCK_MAX_KEYS];
  size_t max_write_seen;
  size_t total_bytes_used;
  size_t live_key_count;
} MockFlash;

static inline void mock_flash_init(MockFlash *flash) {
  memset(flash, 0, sizeof(*flash));
}

static inline MockKeySlot *mock_flash_find(MockFlash *flash, uint32_t key) {
  for (size_t i = 0; i < MOCK_MAX_KEYS; i++) {
    if (flash->slots[i].used && flash->slots[i].key == key) {
      return &flash->slots[i];
    }
  }
  return NULL;
}

static bool mock_flash_exists(uint32_t key, void *ctx) {
  return mock_flash_find((MockFlash *)ctx, key) != NULL;
}

static int mock_flash_read_data(uint32_t key, void *buf, size_t buf_size, void *ctx) {
  MockKeySlot *slot = mock_flash_find((MockFlash *)ctx, key);
  if (!slot) {
    return -9; /* E_DOES_NOT_EXIST */
  }
  size_t n = slot->size < buf_size ? slot->size : buf_size;
  memcpy(buf, slot->data, n);
  return (int)n;
}

static int mock_flash_write_data(uint32_t key, const void *data, size_t size, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  if (!data || size == 0 || size > STORAGE_MAX_KEY_BYTES) {
    return -4; /* E_INVALID_ARGUMENT */
  }
  if (size > flash->max_write_seen) {
    flash->max_write_seen = size;
  }

  MockKeySlot *slot = mock_flash_find(flash, key);
  size_t old_size = slot ? slot->size : 0;
  if (flash->total_bytes_used - old_size + size > MOCK_TOTAL_CAPACITY) {
    return -6; /* E_OUT_OF_STORAGE */
  }

  if (!slot) {
    for (size_t i = 0; i < MOCK_MAX_KEYS; i++) {
      if (!flash->slots[i].used) {
        slot = &flash->slots[i];
        slot->used = true;
        slot->key = key;
        flash->live_key_count++;
        break;
      }
    }
  }
  if (!slot) {
    return -6;
  }

  memcpy(slot->data, data, size);
  flash->total_bytes_used = flash->total_bytes_used - old_size + size;
  slot->size = size;
  return (int)size;
}

static int mock_flash_delete_key(uint32_t key, void *ctx) {
  MockFlash *flash = (MockFlash *)ctx;
  MockKeySlot *slot = mock_flash_find(flash, key);
  if (!slot) {
    return -9;
  }
  flash->total_bytes_used -= slot->size;
  flash->live_key_count--;
  memset(slot, 0, sizeof(*slot));
  return 1; /* S_TRUE */
}

static inline StorageBackend mock_flash_make_backend(MockFlash *flash) {
  return (StorageBackend) {
    .exists = mock_flash_exists,
    .read_data = mock_flash_read_data,
    .write_data = mock_flash_write_data,
    .delete_key = mock_flash_delete_key,
    .ctx = flash
  };
}
