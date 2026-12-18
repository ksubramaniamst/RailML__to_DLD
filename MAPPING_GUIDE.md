# Hierarchical Mapping Configuration Guide

## Overview
The RailML to CSV Converter now supports hierarchical mapping for transforming deeply nested RailML elements like `Validity.bitmaskvalidity.weekpatterns.weekpattern.startdate` and **cross-reference resolution** for handling interdependent values across different parts of the RailML structure.

## NEW: Cross-Reference Resolution

### What are Cross-References?
Cross-references in RailML are relationships where elements reference each other through ID attributes. For example:
1. An `operationalTrainVariant` has an `id` attribute
2. An `operationalConnection/Connector/operationalTrainReference` has a `trainVariantRef` attribute that references the `id` from step 1
3. These relationships can continue for multiple levels, creating interdependencies

### How It Works
The converter now includes a sophisticated cross-reference resolution system that:
- **Builds ID Index**: Scans the entire RailML document and creates an index of all ID attributes
- **Maps References**: Identifies all reference attributes (`*ref`, `href`, etc.)
- **Resolves Links**: Automatically looks up referenced elements and enriches the data
- **Multi-level Resolution**: Can resolve references that go several levels deep (configurable)

### Configuration Options
- **Resolve cross-references**: Enable/disable cross-reference resolution
- **Max reference depth**: Choose how many levels deep to resolve (1-10 levels)
  - Level 1: Direct references only
  - Level 5: Default, handles most complex scenarios  
  - Level 10: Maximum depth for extremely complex interdependencies

### Enhanced CSV Output
When cross-reference resolution is enabled, the CSV export includes additional columns:
- `Resolved_[AttributeName]`: Detailed information about resolved references
- `Reference_Count`: Number of references found for this element
- `Total_Resolved_Links`: Total number of resolved cross-references

### Example Cross-Reference Scenario
```xml
<!-- Element with ID that others will reference -->
<operationalTrainVariant id="TV_123" trainNumber="IC123">
  <trainName>Intercity Express</trainName>
</operationalTrainVariant>

<!-- Element that references the above ID -->
<operationalConnection>
  <Connector>
    <operationalTrainReference trainVariantRef="TV_123"/>
  </Connector>
</operationalConnection>
```

**Result**: The converter will automatically link these elements and show in the CSV that the `operationalTrainReference` points to train "IC123 Intercity Express".

## Mapping CSV Structure

### Required Columns:
- `mapping_type` - Type of mapping pattern
- `source_path` - Hierarchical path to the element  
- `source_attribute` - Attribute name to map
- `source_value` - Original value to match (`*` = any value)
- `target_field` - Output field name
- `target_value` - Mapped output value or formatter
- `condition` - Optional filtering condition

## Mapping Types

### 1. **path_exact** - Exact Path Match
Maps exact hierarchical paths using slash notation:
```csv
path_exact,railML/timetable/Validity/bitmaskvalidity/weekpatterns/weekpattern,startdate,*,schedule_start_date,format_date,
```

### 2. **path_wildcard** - Pattern Matching
Uses wildcards (*) for flexible path matching:
```csv
path_wildcard,*/operationalTrain,trainNumber,*,train_id,,
path_wildcard,*/weekpattern,startdate,*,pattern_start,,
```

### 3. **element_context** - Context-Aware Mapping
Maps elements based on parent context:
```csv
element_context,weekpattern,startdate,*,week_start_date,,parent_contains=weekpatterns
```

## Hierarchical Path Examples

### Example 1: Nested Validity Elements
**RailML Structure:**
```xml
<Validity>
  <bitmaskvalidity>
    <weekpatterns>
      <weekpattern startdate="2024-03-15" enddate="2024-12-31">
```

**Mapping Configuration:**
```csv
mapping_type,source_path,source_attribute,source_value,target_field,target_value,condition
path_exact,Validity.bitmaskvalidity.weekpatterns.weekpattern,startdate,*,schedule_start_date,format_date,
path_exact,Validity.bitmaskvalidity.weekpatterns.weekpattern,enddate,*,schedule_end_date,format_date,
```

### Example 2: Operational Train Information
**RailML Structure:**
```xml
<operationalTrains>
  <operationalTrain trainNumber="IC123" trainType="passenger">
    <trainInformation departure="08:30:00" arrival="12:45:00"/>
  </operationalTrain>
</operationalTrains>
```

**Mapping Configuration:**
```csv
mapping_type,source_path,source_attribute,source_value,target_field,target_value,condition
path_exact,operationalTrains.operationalTrain,trainNumber,*,train_id,,
path_exact,operationalTrains.operationalTrain,trainType,passenger,service_type,Passenger Service,
path_exact,operationalTrains.operationalTrain.trainInformation,departure,*,departure_time,format_time,
path_exact,operationalTrains.operationalTrain.trainInformation,arrival,*,arrival_time,format_time,
```

## Path Notation Formats

### Dot Notation (Recommended)
```
Validity.bitmaskvalidity.weekpatterns.weekpattern.startdate
operationalTrains.operationalTrain.trainInformation.departure
```

### Slash Notation 
```
railML/timetable/Validity/bitmaskvalidity/weekpatterns/weekpattern
railML/timetable/operationalTrains/operationalTrain/trainInformation
```

### Wildcard Patterns
```
*/weekpattern        # Matches any path ending with weekpattern
*/operationalTrain   # Matches any path ending with operationalTrain  
**/trainInformation  # Matches trainInformation at any level
```

## Value Transformations

### Built-in Formatters:
- `format_date` - Converts date to readable format
- `format_time` - Converts time to HH:MM format  
- `format_uppercase` - Converts to uppercase
- `format_lowercase` - Converts to lowercase

### Value Mapping:
```csv
source_value,target_value
passenger,Passenger Service
freight,Freight Service
1234567,Daily (All Week)
12345,Weekdays Only
67,Weekend Only
```

## Usage Example

1. Create mapping CSV file with hierarchical rules
2. Load RailML file in the application
3. Select your mapping CSV file
4. Convert to dataset - mappings will be automatically applied
5. Export to CSV with transformed field names and values

## Tips for Complex Hierarchies

1. **Use Structure Path**: For deeply nested elements like `Validity.bitmaskvalidity.weekpatterns.weekpattern.startdate`
2. **Test Patterns**: Start with exact paths, then use wildcards for broader matching
3. **Context Mapping**: Use element_context for elements that appear in multiple places
4. **Multiple Rules**: You can have multiple mapping rules for the same element
5. **Precedence**: Exact matches take priority over wildcard patterns

This enables transformation of complex RailML hierarchies into user-friendly, domain-specific output formats.