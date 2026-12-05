import { configure } from '@testing-library/react';

// findBy*, waitFor and waitForElementToBeRemoved give up after 1 s by default, which a loaded CI runner exceeds on healthy
// tests (#3782). A file that sets its own asyncUtilTimeout still wins: its configure() runs after this setup file.
if (process.env.CI) configure({ asyncUtilTimeout: 10_000 });
