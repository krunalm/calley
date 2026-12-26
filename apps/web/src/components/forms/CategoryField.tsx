import { useCategoryList } from '@/hooks/use-categories';

import { SelectField } from './SelectField';

interface CategoryFieldProps {
  id: string;
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
}

/** Which calendar an event or task belongs to. */
export function CategoryField(props: CategoryFieldProps) {
  const categories = useCategoryList();
  return (
    <SelectField
      {...props}
      label="Category"
      placeholder="Select category"
      options={categories.map((category) => ({
        value: category.id,
        label: (
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: category.color }}
            />
            {category.name}
          </div>
        ),
      }))}
    />
  );
}
