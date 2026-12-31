// The author filter the lists share: the user is one choice, whether a row stores them as the user or by their login.
import { PersonIcon } from '@primer/octicons-react';
import { authorName } from '../Author.tsx';
import { personOf } from '../userName.ts';
import { type FilterField, textValues } from './facets.ts';

const storedAuthors = textValues('author');

export const AUTHOR_FIELD: FilterField = { key: 'author', label: 'Author', icon: PersonIcon, values: (row) => storedAuthors(row).map(personOf), valueNamed: personOf, name: authorName };
