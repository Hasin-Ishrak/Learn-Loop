import { Injectable } from "@nestjs/common";

/**
 * Current time as a provider, so tests can move it (OTP expiry). Code that
 * compares against stored expiry times passes `clock.now()` into SQL instead
 * of using the database's `now()`.
 */
@Injectable()
export class Clock {
  now(): Date {
    return new Date();
  }
}
