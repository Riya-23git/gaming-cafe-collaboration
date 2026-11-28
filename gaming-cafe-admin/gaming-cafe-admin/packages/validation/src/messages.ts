import { z } from 'zod';

/**
 * Plain-language default messages (shown next to form fields by all three apps). Zod 4's defaults are developer
 * wording ("Invalid input: expected string, received undefined"); schemas that pass their own message keep it.
 */
z.config({
  customError: (iss) => {
    switch (iss.code) {
      case 'invalid_type':
        return iss.input === undefined || iss.input === null ? 'Required' : 'Invalid value';
      case 'too_small':
        if (iss.origin === 'string') return Number(iss.minimum) <= 1 ? 'Required' : `Must be at least ${iss.minimum} characters`;
        if (iss.origin === 'array' || iss.origin === 'set') return `Choose at least ${iss.minimum}`;
        return `Must be at least ${iss.minimum}`;
      case 'too_big':
        if (iss.origin === 'string') return `At most ${iss.maximum} characters`;
        if (iss.origin === 'array' || iss.origin === 'set') return `At most ${iss.maximum} items`;
        return `Must be at most ${iss.maximum}`;
      case 'invalid_format':
        if (iss.format === 'email') return 'Enter a valid email address';
        if (iss.format === 'url') return 'Enter a valid link (https://…)';
        if (iss.format === 'datetime' || iss.format === 'date') return 'Enter a valid date';
        return 'Invalid format';
      case 'invalid_value':
        return iss.input === undefined ? 'Required' : 'Choose one of the options';
      case 'unrecognized_keys':
        return `Unknown field${iss.keys.length > 1 ? 's' : ''}: ${iss.keys.join(', ')}`;
      default:
        return undefined;
    }
  },
});

export {};
